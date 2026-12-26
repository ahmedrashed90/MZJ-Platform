import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import postgres from "postgres";

let client: ReturnType<typeof postgres> | null = null;
let lockClient: ReturnType<typeof postgres> | null = null;
let lockClientReady: Promise<void> | null = null;

export function databaseConfigured() {
  return Boolean(String(process.env.DATABASE_URL || "").trim());
}

export function getSql() {
  const connectionString = String(process.env.DATABASE_URL || "").trim();
  if (!connectionString) {
    const error = new Error("DATABASE_URL is not configured");
    (error as Error & { code?: string }).code = "DATABASE_NOT_CONFIGURED";
    throw error;
  }

  if (!client) {
    client = postgres(connectionString, {
      max: 4,
      prepare: false,
      connect_timeout: 12,
      idle_timeout: 20,
      max_lifetime: 60 * 30,
      onnotice: () => undefined,
    });
  }

  return client;
}

function getLockSql() {
  const connectionString = String(process.env.DATABASE_URL || "").trim();
  if (!connectionString) {
    const error = new Error("DATABASE_URL is not configured");
    (error as Error & { code?: string }).code = "DATABASE_NOT_CONFIGURED";
    throw error;
  }

  if (!lockClient) {
    lockClient = postgres(connectionString, {
      max: 4,
      prepare: false,
      connect_timeout: 12,
      idle_timeout: 20,
      max_lifetime: 60 * 30,
      onnotice: () => undefined,
    });
  }

  return lockClient;
}

async function ensureLockClientReady(sql: ReturnType<typeof postgres>) {
  if (!lockClientReady) {
    lockClientReady = sql.unsafe("select 1").then(() => undefined).catch((error) => {
      lockClientReady = null;
      throw error;
    });
  }
  await lockClientReady;
}

export function databaseAdvisoryLockPair(lockKey: string): readonly [number, number] {
  const normalizedKey = String(lockKey || "").trim();
  const digest = createHash("sha256").update(normalizedKey, "utf8").digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)] as const;
}

/**
 * Advisory locks are session locks, so each one needs a dedicated connection from the small lock pool.
 * A request that takes one lock and, inside it, another (lead import → service classification) used to reserve a
 * SECOND connection while still holding the first. With only four connections, four concurrent requests could each
 * hold one and wait for another forever (HTTP 504). Locks taken inside a lock now run on the connection the outer
 * lock already reserved: a request holds exactly one lock connection however deeply locks are nested, and
 * Postgres session locks are re-entrant on the same connection.
 */
type HeldLockConnection = { reserved: any; active: boolean };
const heldLockConnection = new AsyncLocalStorage<HeldLockConnection>();

function usableHeldLockConnection() {
  const held = heldLockConnection.getStore();
  return held?.active ? held : null;
}

async function withReservedLockConnection<T>(work: (reserved: any) => Promise<T>): Promise<T> {
  const held = usableHeldLockConnection();
  if (held) return work(held.reserved);
  const locks = getLockSql();
  await ensureLockClientReady(locks);
  const reserved = await locks.reserve();
  const holder: HeldLockConnection = { reserved, active: true };
  try {
    return await heldLockConnection.run(holder, () => work(reserved));
  } finally {
    holder.active = false;
    await reserved.release();
  }
}

export async function withDatabaseAdvisoryLock<T>(lockKey: string, work: () => Promise<T>): Promise<T> {
  const normalizedKey = String(lockKey || "").trim();
  if (!normalizedKey) return work();

  const [lockNamespace, lockValue] = databaseAdvisoryLockPair(`session:${normalizedKey}`);
  return withReservedLockConnection(async (reserved) => {
    await reserved`select pg_advisory_lock(${lockNamespace}::integer,${lockValue}::integer)`;
    try {
      return await work();
    } finally {
      await reserved`select pg_advisory_unlock(${lockNamespace}::integer,${lockValue}::integer)`.catch(() => undefined);
    }
  });
}

/**
 * Non-blocking form of the same session advisory lock. A scheduled invocation
 * must not spend its runtime waiting for an active manual or scheduled sync.
 * Existing callers of withDatabaseAdvisoryLock keep their original behavior.
 */
export async function tryWithDatabaseAdvisoryLock<T>(
  lockKey: string,
  work: () => Promise<T>,
): Promise<{ acquired: boolean; result?: T }> {
  const normalizedKey = String(lockKey || "").trim();
  if (!normalizedKey) return { acquired: true, result: await work() };
  const [lockNamespace, lockValue] = databaseAdvisoryLockPair(`session:${normalizedKey}`);
  return withReservedLockConnection(async (reserved) => {
    let acquired = false;
    try {
      const [row] = await reserved<{ acquired: boolean }[]>`
        select pg_try_advisory_lock(${lockNamespace}::integer,${lockValue}::integer) as acquired
      `;
      acquired = Boolean(row?.acquired);
      if (!acquired) return { acquired: false };
      return { acquired: true, result: await work() };
    } finally {
      if (acquired) {
        await reserved`select pg_advisory_unlock(${lockNamespace}::integer,${lockValue}::integer)`.catch(() => undefined);
      }
    }
  });
}

function splitSqlStatements(sqlText: string) {
  const statements: string[] = [];
  let current = "";
  let singleQuoted = false;
  let doubleQuoted = false;
  let lineComment = false;
  let blockComment = false;
  let dollarTag = "";

  for (let index = 0; index < sqlText.length; index += 1) {
    const char = sqlText[index];
    const next = sqlText[index + 1] || "";

    if (lineComment) {
      current += char;
      if (char === "\n") lineComment = false;
      continue;
    }

    if (blockComment) {
      current += char;
      if (char === "*" && next === "/") {
        current += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }

    if (dollarTag) {
      if (sqlText.startsWith(dollarTag, index)) {
        current += dollarTag;
        index += dollarTag.length - 1;
        dollarTag = "";
      } else {
        current += char;
      }
      continue;
    }

    if (!singleQuoted && !doubleQuoted && char === "-" && next === "-") {
      current += char + next;
      index += 1;
      lineComment = true;
      continue;
    }

    if (!singleQuoted && !doubleQuoted && char === "/" && next === "*") {
      current += char + next;
      index += 1;
      blockComment = true;
      continue;
    }

    if (!doubleQuoted && char === "'") {
      current += char;
      if (singleQuoted && next === "'") {
        current += next;
        index += 1;
      } else {
        singleQuoted = !singleQuoted;
      }
      continue;
    }

    if (!singleQuoted && char === '"') {
      current += char;
      if (doubleQuoted && next === '"') {
        current += next;
        index += 1;
      } else {
        doubleQuoted = !doubleQuoted;
      }
      continue;
    }

    if (!singleQuoted && !doubleQuoted && char === "$") {
      const match = sqlText.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        index += dollarTag.length - 1;
        continue;
      }
    }

    if (!singleQuoted && !doubleQuoted && char === ";") {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      continue;
    }

    current += char;
  }

  const finalStatement = current.trim();
  if (finalStatement) statements.push(finalStatement);
  return statements;
}

function withoutLeadingSqlComments(value: string): string {
  let statement = value.trimStart();
  // A migration can start with SQL comments before BEGIN. Postgres.js must
  // never execute that BEGIN on an unreserved connection from its pool.
  while (statement.startsWith('--') || statement.startsWith('/*')) {
    if (statement.startsWith('--')) {
      const end = statement.indexOf('\n');
      if (end < 0) return '';
      statement = statement.slice(end + 1).trimStart();
    } else {
      const end = statement.indexOf('*/');
      if (end < 0) return '';
      statement = statement.slice(end + 2).trimStart();
    }
  }
  return statement.trim();
}

export async function runSqlScript(sqlText: string) {
  const sql = getSql();
  const statements = splitSqlStatements(sqlText).filter(statement => withoutLeadingSqlComments(statement).length > 0);
  const transactionWrapped = statements.length >= 2
    && /^begin(?:\s+transaction)?$/i.test(withoutLeadingSqlComments(statements[0]))
    && /^(?:commit|end)(?:\s+transaction)?$/i.test(withoutLeadingSqlComments(statements[statements.length - 1]));
  if (transactionWrapped) {
    await sql.begin(async (tx) => {
      for (const statement of statements.slice(1, -1)) await tx.unsafe(statement);
    });
    return;
  }
  for (const statement of statements) await sql.unsafe(statement);
}
