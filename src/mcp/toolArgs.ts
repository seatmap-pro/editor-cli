import { INVALID_PARAMS, RpcError } from './protocol.js';

export function present(args: Record<string, unknown>, name: string): boolean {
  const value = args[name];
  return value !== undefined && value !== null;
}

export function optionalString(args: Record<string, unknown>, name: string): string | undefined {
  if (!present(args, name)) return undefined;
  const value = args[name];
  if (typeof value !== 'string') {
    throw new RpcError(INVALID_PARAMS, `"${name}" must be a string`);
  }
  if (value.length === 0) {
    throw new RpcError(INVALID_PARAMS, `"${name}" must not be empty; omit it instead`);
  }
  return value;
}

export function optionalInteger(args: Record<string, unknown>, name: string): number | undefined {
  if (!present(args, name)) return undefined;
  const value = args[name];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new RpcError(INVALID_PARAMS, `"${name}" must be a whole number`);
  }
  return value;
}

export function requireId(args: Record<string, unknown>, name: string): number {
  const value = optionalInteger(args, name);
  if (value === undefined) throw new RpcError(INVALID_PARAMS, `"${name}" is required`);
  if (value <= 0) throw new RpcError(INVALID_PARAMS, `"${name}" must be a positive id`);
  return value;
}

export function optionalId(args: Record<string, unknown>, name: string): number | undefined {
  const value = optionalInteger(args, name);
  if (value === undefined) return undefined;
  if (value <= 0) throw new RpcError(INVALID_PARAMS, `"${name}" must be a positive id`);
  return value;
}

export function pageSize(args: Record<string, unknown>, fallback: number): number {
  const value = optionalInteger(args, 'limit');
  if (value === undefined) return fallback;
  if (value < 1) throw new RpcError(INVALID_PARAMS, '"limit" must be at least 1');
  return value;
}

export function pageIndex(args: Record<string, unknown>): number {
  const value = optionalInteger(args, 'page');
  if (value === undefined) return 0;
  if (value < 0) throw new RpcError(INVALID_PARAMS, '"page" must not be negative');
  return value;
}

export function optionalBoolean(args: Record<string, unknown>, name: string): boolean {
  if (!present(args, name)) return false;
  const value = args[name];
  if (typeof value !== 'boolean') {
    throw new RpcError(INVALID_PARAMS, `"${name}" must be a boolean`);
  }
  return value;
}
