// Supabase-backed alpha events API.
//
// Drop this file in next to your existing `supabase.ts` (same folder).
// Adjust the import path if your supabase client lives somewhere else.
//
// Used by GenZab.tsx:
//   - loginWithCode    → entry screen sign-in
//   - listAlphaEvents  → fetch on sign-in + refresh after createAlphaEvent
//   - createAlphaEvent → persists a new event when the user taps "Create Event"
//   - joinEvent        → upsert RSVP when user attends
//   - leaveEvent       → delete RSVP when user un-attends

import { supabase } from '../supabase';

// ─── Auth ────────────────────────────────────────────────────────────────────

export async function loginWithCode(name: string, code: string) {
  const { data, error } = await supabase.rpc('login_with_code', {
    input_name: name.trim(),
    input_code: code.trim(),
  });

  if (error) throw error;

  return data;
}

// ─── Read ────────────────────────────────────────────────────────────────────

export async function listAlphaEvents() {
  const { data, error } = await supabase
    .from('events')
    .select(`
      id,
      title,
      time,
      location,
      host_name,
      host_id,
      description,
      dress_code,
      bring,
      photo_url,
      link_url,
      event_attendees (
        user_id,
        profiles (
          id,
          display_name
        )
      )
    `)
    .order('time', { ascending: true });

  if (error) throw error;

  return data ?? [];
}

// ─── Create ──────────────────────────────────────────────────────────────────
//
// Persists a new event row. Returns the freshly-inserted row so the caller
// can pick up the canonical `id` (uuid) without re-fetching the whole list.
//
// Note: column names must match your `events` table exactly. If your schema
// uses different names (e.g. `starts_at` instead of `time`, or `cover_url`
// instead of `photo_url`), rename them in BOTH this function and in the
// `addEvent` payload inside GenZab.tsx so the two stay in sync.

export interface CreateAlphaEventInput {
  title: string;
  time: string;            // ISO 8601, e.g. "2026-09-26T18:00:00"
  location: string;
  description: string;
  dress_code: string;
  bring: string;
  host_name: string;
  host_id: string | null;  // uuid of the creator (currentUser.id)
  photo_url: string;
  link_url: string;
}

export async function createAlphaEvent(input: CreateAlphaEventInput) {
  const { data, error } = await supabase
    .from('events')
    .insert({
      title: input.title,
      time: input.time,
      location: input.location,
      description: input.description,
      dress_code: input.dress_code,
      bring: input.bring,
      host_name: input.host_name,
      host_id: input.host_id,
      photo_url: input.photo_url,
      link_url: input.link_url,
    })
    .select()
    .single();

  if (error) throw error;

  // If a host_id was provided, automatically add the creator to
  // event_attendees so they show up as attending their own event.
  // Failures here are non-fatal — the event itself was created.
  if (data?.id && input.host_id) {
    try {
      await supabase
        .from('event_attendees')
        .upsert(
          { event_id: data.id, user_id: input.host_id },
          { onConflict: 'event_id,user_id' }
        );
    } catch (attendErr) {
      // eslint-disable-next-line no-console
      console.warn('Auto-attend creator failed:', attendErr);
    }
  }

  return data;
}

// ─── Update ──────────────────────────────────────────────────────────────────
//
// Patches an existing event row. Only fields present in `patch` are updated,
// so partial edits don't accidentally null out other columns. Returns the
// updated row.

export interface UpdateAlphaEventPatch {
  title?: string;
  time?: string;            // ISO 8601 if updating
  location?: string;
  description?: string;
  dress_code?: string;
  bring?: string;
  host_name?: string;
  photo_url?: string;
  link_url?: string;
}

export async function updateAlphaEvent(
  eventId: string,
  patch: UpdateAlphaEventPatch
) {
  const { data, error } = await supabase
    .from('events')
    .update(patch)
    .eq('id', eventId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

// ─── Delete ──────────────────────────────────────────────────────────────────
//
// Removes an event row by its uuid. Note: any rows in `event_attendees` that
// reference this event must either cascade on delete (configured at the SQL
// level) or be cleaned up manually here. The simplest path is to add
// ON DELETE CASCADE to the foreign key in your migration; if you haven't,
// uncomment the explicit attendees delete below.

export async function deleteAlphaEvent(eventId: string) {
  // Optional: explicitly clear attendees first if your FK doesn't cascade.
  // const { error: attendeesErr } = await supabase
  //   .from('event_attendees')
  //   .delete()
  //   .eq('event_id', eventId);
  // if (attendeesErr) throw attendeesErr;

  const { error } = await supabase
    .from('events')
    .delete()
    .eq('id', eventId);

  if (error) throw error;
}

// ─── Attendance ──────────────────────────────────────────────────────────────

export async function joinEvent(eventId: string, userId: string) {
  const { error } = await supabase
    .from('event_attendees')
    .upsert(
      {
        event_id: eventId,
        user_id: userId,
      },
      {
        onConflict: 'event_id,user_id',
      }
    );

  if (error) throw error;
}

export async function leaveEvent(eventId: string, userId: string) {
  const { error } = await supabase
    .from('event_attendees')
    .delete()
    .eq('event_id', eventId)
    .eq('user_id', userId);

  if (error) throw error;
}

// ─── Chat messages ───────────────────────────────────────────────────────────
//
// Persisted chatroom messages backed by the `messages` table. The shape
// returned mirrors the local `ChatMessage` interface used by the UI so the
// caller can hand the result straight to `setMessages(...)` without massaging.
//
// Expected schema (adjust column names to match your migration):
//   messages
//     id          uuid       primary key default gen_random_uuid()
//     event_id    uuid       references events(id) on delete cascade
//     user_id     uuid       references profiles(id)
//     text        text
//     photo_url   text       default ''
//     file_url    text       default ''
//     created_at  timestamptz default now()
//
// The select embeds the author's profile so we can render `display_name`
// without a second round-trip. PostgREST returns the joined row under the
// relation name, so we collapse it into a flat `author` string for the UI.

export interface ChatMessageRow {
  id: number | string;
  author: string;
  text: string;
  photoUrl: string;
  fileUrl: string;
  createdAt: string;
}

function mapMessageRow(row: any): ChatMessageRow {
  const profile = row?.profiles;
  const authorName =
    (profile && (profile.display_name || profile.name)) || 'Unknown';
  return {
    id: row?.id ?? Date.now(),
    author: authorName,
    text: row?.text ?? '',
    photoUrl: row?.photo_url ?? '',
    fileUrl: row?.file_url ?? '',
    createdAt: row?.created_at ?? new Date().toISOString(),
  };
}

export async function listEventMessages(
  eventId: string
): Promise<ChatMessageRow[]> {
  const { data, error } = await supabase
    .from('messages')
    .select(`
      id,
      event_id,
      user_id,
      text,
      photo_url,
      file_url,
      created_at,
      profiles (
        id,
        display_name
      )
    `)
    .eq('event_id', eventId)
    .order('created_at', { ascending: true });

  if (error) throw error;

  return (data ?? []).map(mapMessageRow);
}

export async function sendEventMessage(
  eventId: string,
  userId: string,
  text: string,
  extras?: { photoUrl?: string; fileUrl?: string }
) {
  const { data, error } = await supabase
    .from('messages')
    .insert({
      event_id: eventId,
      user_id: userId,
      text: text ?? '',
      photo_url: extras?.photoUrl ?? '',
      file_url: extras?.fileUrl ?? '',
    })
    .select(`
      id,
      event_id,
      user_id,
      text,
      photo_url,
      file_url,
      created_at,
      profiles (
        id,
        display_name
      )
    `)
    .single();

  if (error) throw error;

  return data ? mapMessageRow(data) : null;
}
