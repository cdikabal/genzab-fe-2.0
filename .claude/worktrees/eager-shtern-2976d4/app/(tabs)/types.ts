export interface ChatMessage {
  id: number;
  author: string;
  text: string;
  photoUrl: string;
  fileUrl: string;
  createdAt: string;
}

export interface AppEvent {
  id: number;
  // Original backend (Supabase) event id — kept around so joinEvent /
  // leaveEvent / future row-level mutations can target the actual DB row.
  // Optional because seeded / locally-created events may not have one yet.
  backendId?: string;
  title: string;
  time: string;
  displayTime?: string;
  rawTimeInput?: string;
  location: string;
  attendeesNames: string[];
  description: string;
  dressCode: string;
  bring: string;
  host: string;
  creatorName?: string;
  // Additional co-hosts the creator has promoted via the Share icon. Everyone
  // in this list (plus the creator) counts as a "host" for Share/Edit flows.
  coHosts?: string[];
  createdByUser?: boolean;
  photoUrl: string;
  linkUrl: string;
  chatMessages: ChatMessage[];
}

// A person in the mock GenZab contacts book. Used by the contact picker that
// powers Add-hosts and Share-event flows.
export interface GenZabContact {
  id: string;
  name: string;
  handle: string;
}

export interface ParseResult {
  formatted: string;
  displayFormatted: string;
  preview: string;
  dateUnderstood: boolean;
  timeUnderstood: boolean;
}

export type AttachmentSource = 'photo' | 'gdrive' | 'onedrive';

export interface PendingAttachment {
  source: AttachmentSource;
  label: string;
}

export type ShareAction = 'addHosts' | 'share';
