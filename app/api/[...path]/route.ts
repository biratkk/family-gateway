import { handleNextRequest } from '../../../src/http/runtime.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handleNextRequest;
export const POST = handleNextRequest;
export const DELETE = handleNextRequest;
export const PATCH = handleNextRequest;
export const PUT = handleNextRequest;
export const HEAD = handleNextRequest;
export const OPTIONS = handleNextRequest;
