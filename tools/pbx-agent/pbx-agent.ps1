# MZJ PBX agent: reads call records (CDR) from the Grandstream UCM and sends them to the platform.
# Read-only on the PBX: it only calls challenge, login and cdrapi. It never sends "delete".
param([ValidateSet('Setup','Test','Sync','Install','Uninstall')][string]$Mode = 'Sync')

$ErrorActionPreference = 'Stop'
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $Dir 'config.json'
$StateFile = Join-Path $Dir 'state.json'
$LogFile = Join-Path $Dir 'agent.log'
$TaskName = 'MZJ PBX Agent'
$StartDate = [datetime]'2027-01-01'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Log([string]$Text) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Text
  Write-Host $line
  if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile "$LogFile.old" -Force }
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

function Protect([securestring]$Value) { ConvertFrom-SecureString $Value }
function Reveal([string]$Value) {
  $secure = ConvertTo-SecureString $Value
  (New-Object System.Net.NetworkCredential('', $secure)).Password
}

# The PBX uses a self-signed certificate; it is accepted for PBX requests only, never for the platform.
if (-not ('MzjPbxTrust' -as [type])) {
  Add-Type -TypeDefinition @'
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
public static class MzjPbxTrust {
  public static RemoteCertificateValidationCallback Callback = delegate(object s, X509Certificate c, X509Chain ch, SslPolicyErrors e) { return true; };
}
'@
}

function PostJson([string]$Url, [string]$Body, [hashtable]$Headers, [bool]$IsPbx) {
  $request = [Net.HttpWebRequest]::Create($Url)
  $request.Method = 'POST'
  $request.ContentType = 'application/json; charset=utf-8'
  $request.Timeout = 60000
  if ($IsPbx) { $request.ServerCertificateValidationCallback = [MzjPbxTrust]::Callback; $request.Proxy = $null }
  foreach ($key in $Headers.Keys) { $request.Headers.Add($key, $Headers[$key]) }
  $bytes = [Text.Encoding]::UTF8.GetBytes($Body)
  $request.ContentLength = $bytes.Length
  try {
    $stream = $request.GetRequestStream(); $stream.Write($bytes, 0, $bytes.Length); $stream.Close()
    $response = $request.GetResponse()
  } catch [Net.WebException] {
    if (-not $_.Exception.Response) { throw "Cannot reach $Url : $($_.Exception.Message)" }
    $reader = New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())
    throw "HTTP $([int]$_.Exception.Response.StatusCode) from $Url : $($reader.ReadToEnd())"
  }
  $reader = New-Object IO.StreamReader($response.GetResponseStream(), [Text.Encoding]::UTF8)
  $text = $reader.ReadToEnd(); $response.Close()
  $text
}

function PbxCall($Config, [hashtable]$Request) {
  $text = PostJson "https://$($Config.pbxHost):$($Config.pbxPort)/api" (@{ request = $Request } | ConvertTo-Json -Compress) @{} $true
  $data = $text | ConvertFrom-Json
  if ($null -ne $data.status -and $data.status -ne 0) { throw "PBX refused '$($Request.action)' (status $($data.status))" }
  $data
}

function Connect-Pbx($Config) {
  $challenge = (PbxCall $Config @{ action = 'challenge'; user = $Config.pbxUser; version = '1.0' }).response.challenge
  $md5 = [Security.Cryptography.MD5]::Create()
  $hash = $md5.ComputeHash([Text.Encoding]::UTF8.GetBytes($challenge + (Reveal $Config.pbxPassword)))
  $token = -join ($hash | ForEach-Object { $_.ToString('x2') })
  (PbxCall $Config @{ action = 'login'; user = $Config.pbxUser; token = $token }).response.cookie
}

# All call legs inside one cdrapi item (main_cdr, sub_cdr_N, or the item itself).
function Get-Legs($Node) {
  if ($null -eq $Node -or $Node -is [string] -or $Node -is [ValueType]) { return }
  if ($Node -is [array]) { foreach ($child in $Node) { Get-Legs $child }; return }
  if ($Node.PSObject.Properties['start'] -and $Node.PSObject.Properties['src']) { return $Node }
  foreach ($property in $Node.PSObject.Properties) { Get-Legs $property.Value }
}

# Reads one time window; splits it when the PBX page limit (1000) is reached.
function Read-Window($Config, [string]$Cookie, [datetime]$From, [datetime]$To, $Calls) {
  $data = PbxCall $Config @{ action = 'cdrapi'; cookie = $Cookie; format = 'json'; numRecords = '1000'
    startTime = $From.ToString('yyyy-MM-ddTHH:mm:ss'); endTime = $To.ToString('yyyy-MM-ddTHH:mm:ss') }
  $root = $data.cdr_root
  if ($null -eq $root) { $root = $data.response.cdr_root }
  if ($null -eq $root) { return }
  $items = @($root)
  $total = 0
  foreach ($item in $items) {
    foreach ($leg in @(Get-Legs $item)) {
      $total++
      $key = [string]$item.cdr
      if (-not $key) { $key = [string]$leg.session }
      if (-not $key) { $key = [string]$leg.uniqueid }
      if (-not $Calls.ContainsKey($key)) { $Calls[$key] = @{} }
      $id = '{0}|{1}|{2}|{3}|{4}' -f $leg.AcctId, $leg.uniqueid, $leg.dst, $leg.start, $leg.dstchannel_ext
      $Calls[$key][$id] = [ordered]@{ uniqueid = $leg.uniqueid; src = $leg.src; dst = $leg.dst; start = $leg.start; billsec = $leg.billsec
        disposition = $leg.disposition; action_type = $leg.action_type; dstchannel_ext = $leg.dstchannel_ext }
    }
  }
  if (($total -ge 1000) -and (($To - $From).TotalMinutes -gt 10)) {
    $middle = $From.AddSeconds([math]::Floor(($To - $From).TotalSeconds / 2))
    Read-Window $Config $Cookie $From $middle $Calls
    Read-Window $Config $Cookie $middle $To $Calls
  }
}

function Send-Batch($Config, $Batch, [bool]$DryRun) {
  $body = @{ dryRun = $DryRun; calls = @($Batch) } | ConvertTo-Json -Depth 6 -Compress
  $headers = @{ 'x-pbx-key' = (Reveal $Config.ingestKey) }
  (PostJson "$($Config.platformUrl)/api/internal/pbx-ingest" $body $headers $false) | ConvertFrom-Json
}

function Invoke-Pull($Config, [datetime]$From, [datetime]$To, [bool]$DryRun) {
  $cookie = Connect-Pbx $Config
  $calls = @{}
  $cursor = $From
  while ($cursor -lt $To) {
    $next = $cursor.AddDays(1); if ($next -gt $To) { $next = $To }
    Read-Window $Config $cookie $cursor $next $calls
    $cursor = $next
  }
  $batch = New-Object Collections.ArrayList
  $legs = 0; $saved = 0; $results = @()
  foreach ($key in $calls.Keys) {
    $callLegs = @($calls[$key].Values)
    if ($batch.Count -gt 0 -and ($legs + $callLegs.Count) -gt 3000) {
      $result = Send-Batch $Config $batch $DryRun; $results += $result; $saved += $result.saved
      $batch.Clear(); $legs = 0
    }
    [void]$batch.Add([ordered]@{ cdr = $key; legs = $callLegs }); $legs += $callLegs.Count
  }
  # An empty batch is still sent: it tells the platform the agent is alive.
  $result = Send-Batch $Config $batch $DryRun; $results += $result; $saved += $result.saved
  [pscustomobject]@{ calls = $calls.Count; saved = $saved; results = $results }
}

function Read-Config {
  if (-not (Test-Path $ConfigFile)) { throw 'Not configured yet. Run 1-setup.cmd first.' }
  Get-Content $ConfigFile -Raw | ConvertFrom-Json
}

function Ask([string]$Label, [string]$Default) {
  $value = Read-Host "$Label [$Default]"
  if ($value.Trim()) { $value.Trim() } else { $Default }
}

try {
  switch ($Mode) {
    'Setup' {
      $pbxHost = Ask 'PBX local IP' '192.168.100.31'
      $pbxPort = Ask 'PBX API port' '8089'
      $pbxUser = Ask 'PBX API user name' 'cdrapi'
      $password = Read-Host 'PBX API password' -AsSecureString
      $platform = (Ask 'Platform address' 'https://mzj-platform.vercel.app').TrimEnd('/')
      if (-not $platform.StartsWith('https://')) { throw 'The platform address must start with https://' }
      $random = New-Object byte[] 32
      [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)
      $key = -join ($random | ForEach-Object { $_.ToString('x2') })
      @{ pbxHost = $pbxHost; pbxPort = [int]$pbxPort; pbxUser = $pbxUser; pbxPassword = (Protect $password); platformUrl = $platform
         ingestKey = (Protect (ConvertTo-SecureString $key -AsPlainText -Force)) } | ConvertTo-Json | Set-Content $ConfigFile -Encoding UTF8
      Set-Clipboard -Value $key
      Write-Host ''
      Write-Host 'Saved. A new secret key was COPIED to the clipboard.'
      Write-Host 'In Vercel: project > Settings > Environment Variables > add PBX_INGEST_KEY, paste it, Save, then Redeploy.'
    }
    'Test' {
      $config = Read-Config
      $to = Get-Date
      $pull = Invoke-Pull $config $to.AddDays(-7) $to $true
      Log "TEST OK (nothing saved). Calls read from PBX in the last 7 days: $($pull.calls)"
      foreach ($result in $pull.results) {
        Write-Host "Rows: $($result.legs)  Customer calls: $($result.total)  Missed: $($result.missed)"
        $result.reps | ForEach-Object { Write-Host "  Ext $($_.extension): in $($_.inAnswered), out $($_.outTotal) (answered $($_.outAnswered)), talk seconds $($_.talkSeconds)" }
      }
    }
    'Sync' {
      $config = Read-Config
      $to = Get-Date
      $last = $to.AddDays(-1)
      if (Test-Path $StateFile) { $last = New-Object DateTime ([long](Get-Content $StateFile -Raw | ConvertFrom-Json).lastSyncTicks) }
      # One day of overlap picks up long calls and late records; the platform ignores duplicates.
      $from = $last.AddDays(-1)
      if ($from -lt $StartDate) { $from = $StartDate }
      # Before the start date nothing is saved; an empty send still reports that the agent runs.
      if ($from -gt $to) { $from = $to }
      $pull = Invoke-Pull $config $from $to $false
      @{ lastSyncTicks = $to.Ticks } | ConvertTo-Json | Set-Content $StateFile -Encoding UTF8
      Log "Sync OK. Calls read: $($pull.calls), new saved: $($pull.saved)"
    }
    'Install' {
      [void](Read-Config)
      $launcher = Join-Path $Dir 'run-hidden.vbs'
      $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$launcher`""
      $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
      $logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger, $logon -Settings $settings -Force | Out-Null
      Log 'Installed: the agent now runs every 5 minutes while this Windows user is signed in.'
    }
    'Uninstall' {
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Log 'Removed the scheduled task.'
    }
  }
} catch {
  Log "ERROR: $($_.Exception.Message)"
  exit 1
}
