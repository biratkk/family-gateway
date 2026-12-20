export type ProviderId = 'anthropic' | 'openai' | 'openrouter';

export interface Capability {
  capability: 'supported' | 'unsupported' | 'unavailable';
  summary: string;
  reason: string;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  credentialLabel: string;
  credentialPlaceholder: string;
  docsUrl: string;
  sharing: Capability;
  tracking: Capability;
  capabilityLabel: string;
  note: string;
}

export interface ConnectionUsage {
  providerLimitKnown: boolean;
  limitUnits: number | null;
  usedUnits: number | null;
  remainingUnits: number | null;
  remainingCalculated: boolean;
  needsRefresh: boolean;
  resetsAt: string | null;
  resetCadence: string | null;
  resetTimeEstimated: boolean;
  source: 'provider_reported' | 'unknown';
  note: string;
}

export interface ConnectionView {
  id: string;
  provider: ProviderId;
  providerName: string;
  label: string;
  status: 'active' | 'revoked';
  credentialHint: string;
  capabilityLabel: string;
  sharing: Capability;
  tracking: Capability;
  usage: ConnectionUsage;
  note: string;
  createdAt: string;
  verifiedAt: string | null;
  revokedAt: string | null;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface SessionResponse {
  authenticated: boolean;
  user: SessionUser | null;
  csrfToken: string | null;
  auth: { google: boolean; devMode: boolean };
}

export interface GroupSummary {
  id: string;
  name: string;
  ownerId: string;
  role: 'owner' | 'member';
  memberCount: number;
  createdAt: string;
}

export interface GroupMember {
  userId: string;
  email: string;
  name: string;
  role: 'owner' | 'member';
  joinedAt: string;
}

export interface GroupDetail {
  id: string;
  name: string;
  ownerId: string;
  role: 'owner' | 'member';
  createdAt: string;
  members: GroupMember[];
}

export interface InvitationSummary {
  id: string;
  email: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  acceptedAt: string | null;
}

export interface CreatedInvitation extends InvitationSummary {
  token: string;
  invitePath: string;
}

export interface PublicInvitation {
  groupName: string;
  inviterName: string;
  email: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  createdAt: string;
  expiresAt: string;
}

export interface InvitationLookup {
  invitation: PublicInvitation;
  canAccept: boolean;
  reason: 'signed_out' | 'not_pending' | 'email_mismatch' | 'already_member' | null;
}

export interface ActivityRecord {
  id: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  subjectType: string | null;
  subjectId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface RequestSummary {
  id: string;
  groupId: string;
  requesterId: string;
  requesterName: string;
  recipientId: string;
  recipientName: string;
  provider: ProviderId;
  providerName: string;
  percent: number;
  totalAllowanceUnits: number;
  requestedUnits: number;
  windowStart: string;
  windowEnd: string;
  status: 'pending' | 'approved' | 'declined' | 'canceled' | 'expired';
  message: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  expiredAt: string | null;
}

export interface NotificationRecord {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export type OpenCodePilotTierAlias = 'quick' | 'standard' | 'deep';

export interface OpenCodePilotInfo {
  enabled: boolean;
  experimental: true;
  tierAlias: OpenCodePilotTierAlias | null;
  modelSlug: string | null;
  maxOutputTokens: number;
  baseUrl: string;
  warning: string;
  billingNotice: string;
  cancellationNotice: string;
}

export interface OpenCodeCredentialView {
  id: string;
  tool: 'opencode';
  name: string;
  tokenPrefix: string;
  connectionId: string;
  connectionLabel: string | null;
  connectionStatus: 'active' | 'disconnected' | 'missing';
  modelSlug: string | null;
  tierAlias: string | null;
  status: 'active' | 'revoked';
  usable: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface OpenCodePilotResponse {
  pilot: OpenCodePilotInfo;
  credentials: OpenCodeCredentialView[];
}

export interface OpenCodeCredentialSetup {
  baseUrl: string;
  providerId: 'family-gateway';
  model: string;
  experimental: true;
  warning: string;
}

export interface IssuedOpenCodeCredential {
  credential: OpenCodeCredentialView;
  token: string;
  setup: OpenCodeCredentialSetup;
}
