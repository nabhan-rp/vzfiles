export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success: boolean }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface KVNamespace {
  get(key: string, type?: 'text' | 'json'): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface R2ObjectBody {
  body: ReadableStream;
  httpEtag: string;
  writeHttpMetadata(headers: Headers): void;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
}

export interface ServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CloudflareEnv {
  DB?: D1Database;
  PORTAL_KV?: KVNamespace;
  ASSETS_BUCKET?: R2Bucket;
  VZACCOUNTS?: ServiceFetcher;
  APP_DOMAIN?: string;
  ALT_DOMAIN?: string;
  VZ_ACCOUNTS_ISSUER?: string;
  VZ_OIDC_CLIENT_ID?: string;
  AUTH0_DOMAIN?: string;
  ACCOUNT_DASHBOARD_URL?: string;
  SPONSOR_DOMAIN?: string;
  INTERNAL_RPC_SECRET?: string;
}

export interface PagesContext {
  request: Request;
  env: CloudflareEnv;
  params: Record<string, string | string[]>;
  next: () => Promise<Response>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export type PagesFunction = (context: PagesContext) => Promise<Response>;
