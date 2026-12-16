export type MarketingUser = { id: string; full_name?: string; fullName?: string; email?: string | null };
export type MarketingDepartment = { id: string; name: string; is_content: boolean; users: MarketingUser[] };
export type AssignmentAction = { id: string; department_id: string; department_name: string; name: string; percentage: number; admin_only: boolean; sort_order: number };
export type CreativeType = {
  id: string;
  name: string;
  short_code: string;
  primary_department_id: string;
  primary_department_name: string;
  supported_publish_formats: string[];
};
export type CampaignType = { id: string; name: string; short_code: string; code_prefix: string; sequence_value: number };
export type MarketingPlatform = { id: string; code: string; name: string };
export type PlatformPostType = { id: string; platform_id: string; platform_code?: string; name: string; width?: number | null; height?: number | null };
/** Platform-independent required output size; never duplicates by (width,height). */
export type ProductionDimension = { id: string; width?: number | null; height?: number | null; media_type?: 'image' | 'video' | null; aspect_ratio?: string | null; orientation?: 'vertical' | 'horizontal' | 'square' | null; platform_codes?: string[] };
export type Funnel = { id: string; name: string };
export type MarketingLocation = { id: string; code: string; name: string; branch_code?: string | null };
export type StockCar = {
  id: string;
  vin: string;
  car_name: string | null;
  statement: string | null;
  model_year: string | null;
  exterior_color: string | null;
  interior_color: string | null;
  location_id?: string | null;
  location_code?: string | null;
  location_name: string | null;
  branch_code?: string | null;
  status_code?: string | null;
  status_name?: string | null;
  photographed?: boolean;
  photographed_at?: string | null;
  financial_approved?: boolean;
  administrative_approved?: boolean;
  active_transfer_requests?: number;
  active_request_details?: Array<{
    requestId?: string;
    requestNo: string;
    requestKind: string;
    status: string;
    requestedAt?: string | null;
    requestedByName?: string | null;
    sourceLocationName?: string | null;
    destinationLocationName?: string | null;
  }>;
  content_usage?: any[];
};
export type MarketingMeta = {
  ok: boolean;
  users: MarketingUser[];
  departments: MarketingDepartment[];
  contentDepartmentId: string;
  actions: AssignmentAction[];
  creativeTypes: CreativeType[];
  campaignTypes: CampaignType[];
  platforms: MarketingPlatform[];
  postTypes: PlatformPostType[];
  productionDimensions: ProductionDimension[];
  funnels: Funnel[];
  cars: StockCar[];
  connections: any[];
  permissions: { effective: string[] };
};

export type ContentAssignment = { userId: string; dueOn: string; note: string };
export type ExecutionAssignment = { userId: string; contentUserIds: string[]; dueOn: string; note: string };
export type OptionalDepartmentAssignment = { departmentId: string; assignments: ExecutionAssignment[] };
export type PlatformAssignment = { platformId: string; postTypeIds: string[] };
export type CreativeDraft = {
  tempId: string;
  creativeTypeId: string;
  name: string;
  quantity: number;
  cars: StockCar[];
  contentAssignments: ContentAssignment[];
  primaryAssignments: ExecutionAssignment[];
  optionalAssignments: OptionalDepartmentAssignment[];
  platforms: PlatformAssignment[];
  notes?: Record<string, string>;
};

export type RawFolderRequestUser = {
  uid: string;
  name: string;
  folderName?: string;
};

export type RawFolderRequestCreative = {
  name: string;
  folderName: string;
  creativeInstanceId: string;
  creativeIndex: number;
  cars: Array<{ id: string; name: string; folderName?: string }>;
  users: RawFolderRequestUser[];
};

export type RawFolderRequest = {
  monthKey: string;
  campaignCode: string;
  campaignFolderName: string;
  campaignDisplayName?: string;
  driveLetter?: string;
  remoteRoot?: string;
  creatives: RawFolderRequestCreative[];
};

export type RawFolderResult = {
  ok?: boolean;
  message?: string;
  monthKey?: string;
  campaignCode?: string;
  campaignFolderName?: string;
  campaignFolderPath?: string;
  rawRoot?: string;
  driveLetter?: string;
  rawFolders?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
};

export type ExecutionFolderCreation = {
  request: RawFolderRequest;
  result: RawFolderResult;
};
