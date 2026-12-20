import { badRequest } from './errors.ts';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function requireTrimmedString(value: unknown, field: string, minLength: number, maxLength: number): string {
  if (typeof value !== 'string') throw badRequest('invalid_input', `${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length < minLength) {
    throw badRequest('invalid_input', `${field} must be at least ${minLength} characters.`);
  }
  if (trimmed.length > maxLength) {
    throw badRequest('invalid_input', `${field} must be at most ${maxLength} characters.`);
  }
  return trimmed;
}

export function optionalTrimmedString(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest('invalid_input', `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    throw badRequest('invalid_input', `${field} must be at most ${maxLength} characters.`);
  }
  return trimmed;
}

export function normalizeEmail(value: unknown, field = 'Email address'): string {
  if (typeof value !== 'string') throw badRequest('invalid_email', `${field} is required.`);
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw badRequest('invalid_email', `Enter a valid ${field.toLowerCase()}.`);
  }
  return email;
}

export function requireIntegerInRange(value: unknown, field: string, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw badRequest('invalid_input', `${field} must be a whole number between ${min} and ${max}.`);
  }
  return parsed;
}

export function parseIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}
