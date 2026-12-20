import type {
  ConfidentialityLevel, InvitationStatus, AttendanceStatus,
  AgendaResultType, DecisionPriority,
  MinutesStatus, ApprovalMode,
} from '../types';

export interface MeetingOption {
  id: string;
  subject: string;
  request_date: string | null;
  start_time: string | null;
  end_time: string | null;
  location: string;
  status_type: string;
  user_id: string;
  meeting_manager: string | null;
  participant_user_ids: string[] | null;
  org_unit_id: string | null;
}

export interface ProfileOption {
  user_id: string;
  full_name: string | null;
  username: string | null;
  position: string | null;
  primary_unit_id: string | null;
}

export interface OrgUnitOption {
  id: string;
  name: string;
}

export interface AgendaItemOption {
  id: string;
  title: string;
  presenter: string | null;
  duration_minutes: number | null;
  sort_order: number;
}

export interface DraftMeetingInfo {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingType: string;
  startTime: string;
  endTime: string;
  location: string;
  orgUnitId: string;
  orgUnitNameSnapshot: string;
  secretaryUserId: string;
  secretaryNameSnapshot: string;
  chairUserId: string;
  chairNameSnapshot: string;
  notes: string;
  confidentiality: ConfidentialityLevel;
  status: MinutesStatus;
  approvalMode: ApprovalMode | '';
  revisionNumber: number;
  submittedAt: string | null;
}

export type InternalParticipantSource = 'meeting' | 'saved' | 'manual';

export interface DraftInternalParticipant {
  id: string;
  participantId: string | null;
  userId: string;
  nameSnapshot: string;
  positionSnapshot: string;
  orgUnitId: string;
  orgUnitNameSnapshot: string;
  invitationStatus: InvitationStatus;
  attendanceStatus: AttendanceStatus | null;
  delegate: string;
  delegateUserId: string | null;
  delegateName: string;
  notes: string;
  isSignatory?: boolean;
  source: InternalParticipantSource;
}

export type ExternalParticipantSource = 'saved' | 'manual';

export interface DraftExternalParticipant {
  id: string;
  participantId: string | null;
  fullName: string;
  organization: string;
  position: string;
  mobile: string;
  email: string;
  invitationStatus: InvitationStatus;
  attendanceStatus: AttendanceStatus | null;
  notes: string;
  isSignatory?: boolean;
  source: ExternalParticipantSource;
}

export interface DraftAgendaItem {
  id: string;
  meetingAgendaItemId: string;
  order: number;
  title: string;
  description: string;
  presenter: string;
  allocatedTime: string;
  discussionResult: string;
  resultType: AgendaResultType;
  additionalNotes: string;
}

export type FollowupRecurrence = 'none' | 'weekly' | 'monthly';
export type FollowupRecipientType = 'secretary' | 'owner';

export interface DraftDecision {
  status?: import("../types").DecisionStatus;
  progressPercent?: number;
  expectedUpdatedAt?: string;
  id: string;
  /** Stable DB identity. New unsaved decisions receive a UUID immediately so
   * parent/child relations can be sent atomically on the first draft save. */
  decisionId: string | null;
  /** Null for a resolution parent; set to the parent decision UUID for a clause. */
  parentDecisionId: string | null;
  /** 1-based order inside a parent. Null for parent resolutions. */
  clauseOrder: number | null;
  agendaResultId: string | null;
  /** Stable link to the source agenda item (real meeting_agenda_item_id).
   *  Used to resolve agenda_result_id server-side. Never the temp React id. */
  meetingAgendaItemId: string | null;
  title: string;
  description: string;
  primaryOwnerUserId: string;
  relatedUnitIds?: string[];
  coOwners?: string[];
  relatedPeople?: Record<string,string[]>;
  responsibleUnitId: string | null;
  responsibleUnitNameSnapshot: string;
  priority: DecisionPriority;
  startDate: string;
  dueDate: string;
  requiresFollowup: boolean;
  /** Undefined only while loading settings for an existing decision created
   * before/without the periodic-followup fields in the edit payload. */
  followupRecurrence?: FollowupRecurrence;
  followupRecipientType?: FollowupRecipientType;
  nextPeriodicFollowupAt?: string | null;
  latestUpdate: string;
  discussionResult: string;
  resultType: AgendaResultType;
  additionalNotes: string;
  responsiblePartyType: 'internal' | 'external';
  externalResponsibleParticipantId: string | null;
  externalResponsibleNameSnapshot: string;
  externalResponsibleOrganizationSnapshot: string;
  externalResponsiblePositionSnapshot: string;
}

export interface DraftFinalization {
  signDate: string;
  versionNumber: string;
  versionNotes: string;
}

export interface MinutesDraftPayload {
  info: DraftMeetingInfo;
  internalParticipants: DraftInternalParticipant[];
  externalParticipants: DraftExternalParticipant[];
  agendaItems: DraftAgendaItem[];
  decisions: DraftDecision[];
  finalization: DraftFinalization;
}
