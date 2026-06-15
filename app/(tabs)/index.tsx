import * as Haptics from "expo-haptics";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  SectionList,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  GestureHandlerRootView,
  PanGestureHandler,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import {
  createAlphaEvent,
  deleteAlphaEvent,
  joinEvent,
  leaveEvent,
  listAlphaEvents,
  listEventMessages,
  loginWithCode,
  sendEventMessage,
  updateAlphaEvent,
} from "../../services/events"; // adjust path if needed
import { supabase } from "../../supabase";

// ─── Types ────────────────────────────────────────────────────────────────────

interface ChatMessage {
  id: number;
  author: string;
  text: string;
  photoUrl: string;
  fileUrl: string;
  createdAt: string;
}

interface AppEvent {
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
interface GenZabContact {
  id: string;
  name: string;
  handle: string;
}

interface ParseResult {
  formatted: string;
  displayFormatted: string;
  preview: string;
  dateUnderstood: boolean;
  timeUnderstood: boolean;
}

type AttachmentSource = "photo" | "gdrive" | "onedrive";

interface PendingAttachment {
  source: AttachmentSource;
  label: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const { width, height } = Dimensions.get("window");
const HOLD_DURATION_MS = 1000;
const UNLOCK_DELAY_MS = 120;
const ATTENDEE_SIZE = 64;
const LIST_ATTENDEE_SIZE = 52;

const WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

// Mock contact book surfaced by the Add-hosts / Share-event pickers. Gives
// us a workable multi-select experience without a real address-book
// integration. The GenZab handle doubles as the display sub-title.
const MOCK_GENZAB_CONTACTS: GenZabContact[] = [
  { id: "c-1", name: "Alex Rivera", handle: "@alexr" },
  { id: "c-2", name: "Blake Chen", handle: "@blake" },
  { id: "c-3", name: "Cam Patel", handle: "@cam.p" },
  { id: "c-4", name: "Dana Okafor", handle: "@danao" },
  { id: "c-5", name: "Eli Nakamura", handle: "@elin" },
  { id: "c-6", name: "Farah Haddad", handle: "@farah" },
  { id: "c-7", name: "Gabi Moreno", handle: "@gmoreno" },
  { id: "c-8", name: "Harper Lindqvist", handle: "@harps" },
  { id: "c-9", name: "Iris Kowalski", handle: "@iriskz" },
  { id: "c-10", name: "Jordan Dubois", handle: "@jdubois" },
  { id: "c-11", name: "Kai Osei", handle: "@kai_o" },
  { id: "c-12", name: "Luca Bianchi", handle: "@luca_b" },
];

// ─── Utility functions ────────────────────────────────────────────────────────

function sortEvents(items: AppEvent[]): AppEvent[] {
  return [...items].sort(
    (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime(),
  );
}

function getLandingIndex(events: AppEvent[]): number {
  if (!events.length) return 0;
  const now = new Date().getTime();
  const nextIndex = events.findIndex(
    (event) => new Date(event.time).getTime() >= now,
  );
  if (nextIndex !== -1) return nextIndex;

  let mostRecentPastIndex = 0;
  for (let i = 0; i < events.length; i += 1) {
    if (new Date(events[i].time).getTime() < now) {
      mostRecentPastIndex = i;
    }
  }
  return mostRecentPastIndex;
}

function isSamePerson(a: string | undefined, b: string | undefined): boolean {
  return (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
}

function countLabel(event: AppEvent): string {
  return `${event.attendeesNames.length}`;
}

function padNumber(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())} ${padNumber(date.getHours())}:${padNumber(date.getMinutes())}`;
}

function formatDisplayDateTime(date: Date): string {
  const weekday = date.toLocaleDateString("en-US", { weekday: "long" });
  const month = date.toLocaleDateString("en-US", { month: "long" });
  return `${weekday} ${month} ${date.getDate()}, ${date.getFullYear()} at ${padNumber(date.getHours())}:${padNumber(date.getMinutes())}`;
}

function uniqueAttendees(names: string[]): string[] {
  const seen = new Set<string>();
  return (names || []).filter((name) => {
    const normalized = (name || "").trim().toLowerCase();
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

function ensureEventExtras(event: Partial<AppEvent>): AppEvent {
  return {
    description: "",
    dressCode: "",
    bring: "",
    photoUrl: "",
    linkUrl: "",
    ...event,
    id: event.id ?? Date.now(),
    title: event.title ?? "Untitled Event",
    time: event.time ?? "",
    location: event.location ?? "TBD",
    attendeesNames: event.attendeesNames ?? [],
    host: event.host ?? "",
    chatMessages: Array.isArray(event?.chatMessages) ? event.chatMessages : [],
    coHosts: Array.isArray(event?.coHosts) ? event.coHosts : [],
  };
}

// A user counts as a "host" of the event if they created it or if they've
// been promoted via the Add-hosts flow. Hosts see Share/Edit controls.
function isEventHost(
  event: AppEvent | null | undefined,
  name: string,
): boolean {
  if (!event) return false;
  if (event.creatorName && isSamePerson(event.creatorName, name)) return true;
  return (event.coHosts || []).some((coHost) => isSamePerson(coHost, name));
}

// Render a shareable GenZab code / deep-link for the given event. The code
// is stable per-event (derived from its id) so it can be copied and pasted
// by the recipient into the app.
function getEventShareCode(event: AppEvent | null | undefined): string {
  if (!event) return "";
  return `genzab://event/${event.id}`;
}

function getEventShareMessage(event: AppEvent | null | undefined): string {
  if (!event) return "";
  const when = event.displayTime || event.time;
  return `${event.title} — ${when} at ${event.location}\nOpen in GenZab: ${getEventShareCode(event)}`;
}

// ─── Date parser ──────────────────────────────────────────────────────────────

function resolveNumericToken(token: string): number | null {
  const lower = token.toLowerCase();
  if (WORD_NUMBERS[lower] !== undefined) return WORD_NUMBERS[lower];
  const asNumber = Number(token);
  return Number.isFinite(asNumber) ? asNumber : null;
}

function addInterval(base: Date, n: number, unit: string): Date {
  const d = new Date(base);
  if (unit.startsWith("day")) d.setDate(d.getDate() + n);
  else if (unit.startsWith("week")) d.setDate(d.getDate() + n * 7);
  else if (unit.startsWith("month")) d.setMonth(d.getMonth() + n);
  else if (unit.startsWith("year") || unit === "yr" || unit === "yrs")
    d.setFullYear(d.getFullYear() + n);
  else if (unit.startsWith("fortnight")) d.setDate(d.getDate() + n * 14);
  return d;
}

function parseEventDateInput(rawInput: string): ParseResult {
  const input = (rawInput || "").trim();
  const lowered = input.toLowerCase().replace(/,/g, " ");
  const now = new Date();
  const todayMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );

  // Lookup tables
  const monthMap: Record<string, number> = {
    january: 0,
    jan: 0,
    february: 1,
    feb: 1,
    march: 2,
    mar: 2,
    april: 3,
    apr: 3,
    may: 4,
    june: 5,
    jun: 5,
    july: 6,
    jul: 6,
    august: 7,
    aug: 7,
    september: 8,
    sept: 8,
    sep: 8,
    october: 9,
    oct: 9,
    november: 10,
    nov: 10,
    december: 11,
    dec: 11,
  };

  const weekdayMap: Record<string, number> = {
    sunday: 0,
    sun: 0,
    monday: 1,
    mon: 1,
    tuesday: 2,
    tue: 2,
    tues: 2,
    wednesday: 3,
    wed: 3,
    thursday: 4,
    thu: 4,
    thur: 4,
    thurs: 4,
    friday: 5,
    fri: 5,
    saturday: 6,
    sat: 6,
  };

  // Helpers
  function startOfTomorrow(): Date {
    const d = new Date(todayMidnight);
    d.setDate(d.getDate() + 1);
    return d;
  }

  function stripOrdinal(s: string): string {
    return s.replace(/(\d+)(?:st|nd|rd|th)\b/gi, "$1");
  }

  function resolveYear(year: number | null, month: number, day: number): Date {
    const y = year ?? now.getFullYear();
    const candidate = new Date(y, month, day);
    if (year === null && candidate.getTime() < todayMidnight.getTime()) {
      return new Date(y + 1, month, day);
    }
    return candidate;
  }

  function nextWeekday(
    targetDay: number,
    mode: "next" | "this" | "plain",
  ): Date {
    const d = new Date(todayMidnight);
    const currentDay = d.getDay();
    let offset: number;

    if (mode === "next") {
      offset = (targetDay - currentDay + 7) % 7;
      if (offset === 0) offset = 7;
      offset += 7;
    } else if (mode === "this") {
      offset = (targetDay - currentDay + 7) % 7;
      if (offset === 0) offset = 7;
    } else {
      offset = (targetDay - currentDay + 7) % 7;
      if (offset === 0) offset = 7;
    }

    d.setDate(d.getDate() + offset);
    return d;
  }

  const stripped = stripOrdinal(lowered);
  const numWord =
    "(\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
  const unitWord =
    "(day|days|week|weeks|month|months|year|years|yr|yrs|fortnight|fortnights)";

  let baseDate: Date | null = null;
  let dateUnderstood = true;
  let explicitTime: { hour: number; minute: number } | null = null;

  // 1. ISO: 2026-04-18 [T][HH:MM]
  const isoMatch = input.match(
    /(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2})(?::(\d{2}))?)?/,
  );
  if (!baseDate && isoMatch) {
    baseDate = new Date(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3]),
    );
    if (isoMatch[4]) {
      explicitTime = {
        hour: Number(isoMatch[4]),
        minute: Number(isoMatch[5] ?? 0),
      };
    }
  }

  // 2. Numeric slash/dash/dot: M/D, M/D/YY, M/D/YYYY, D/M/YYYY
  if (!baseDate) {
    const numericMatch = stripped.match(
      /\b(\d{1,2})[\/\-\.](\d{1,2})(?:[\/\-\.](\d{2,4}))?\b/,
    );
    if (numericMatch) {
      let a = Number(numericMatch[1]);
      let b = Number(numericMatch[2]);
      const rawYear = numericMatch[3] ? Number(numericMatch[3]) : null;
      const year =
        rawYear !== null ? (rawYear < 100 ? 2000 + rawYear : rawYear) : null;
      let month: number;
      let day: number;
      if (a > 12) {
        day = a;
        month = b - 1;
      } else if (b > 12) {
        month = a - 1;
        day = b;
      } else {
        month = a - 1;
        day = b;
      }
      if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
        baseDate = resolveYear(year, month, day);
      }
    }
  }

  // 3. Named month: "April 18", "April 18th", "18th of April", "Saturday April 18 2026"
  if (!baseDate) {
    const monthNames = Object.keys(monthMap).join("|");
    const namedMonthRe = new RegExp(
      `(?:(?:${Object.keys(weekdayMap).join("|")})\\s+)?` +
        `(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?` +
        `(${monthNames})` +
        `(?:\\s+(\\d{4}))?`,
      "i",
    );
    const namedMonthRe2 = new RegExp(
      `(?:(?:${Object.keys(weekdayMap).join("|")})\\s+)?` +
        `(${monthNames})\\s+` +
        `(\\d{1,2})(?:st|nd|rd|th)?` +
        `(?:\\s+(\\d{4}))?`,
      "i",
    );

    let m = stripped.match(namedMonthRe);
    if (m) {
      const day = Number(m[1]);
      const month = monthMap[m[2].toLowerCase()];
      const year = m[3] ? Number(m[3]) : null;
      baseDate = resolveYear(year, month, day);
    } else {
      m = stripped.match(namedMonthRe2);
      if (m) {
        const month = monthMap[m[1].toLowerCase()];
        const day = Number(m[2]);
        const year = m[3] ? Number(m[3]) : null;
        baseDate = resolveYear(year, month, day);
      }
    }
  }

  // 4. today / tomorrow / yesterday / day-after-tomorrow
  if (!baseDate && /\b(day\s+after\s+tomorrow|overmorrow)\b/.test(lowered)) {
    const d = new Date(todayMidnight);
    d.setDate(d.getDate() + 2);
    baseDate = d;
  }
  if (!baseDate && /\btomorrow\b/.test(lowered)) {
    baseDate = startOfTomorrow();
  }
  if (!baseDate && /\btoday\b/.test(lowered)) {
    baseDate = new Date(todayMidnight);
  }
  if (!baseDate && /\byesterday\b/.test(lowered)) {
    const d = new Date(todayMidnight);
    d.setDate(d.getDate() - 1);
    baseDate = d;
  }

  // 5a. "in N days/weeks/months/years"
  if (!baseDate) {
    const inMatch = stripped.match(
      new RegExp(`\\bin\\s+${numWord}\\s+${unitWord}\\b`, "i"),
    );
    if (inMatch) {
      const n = resolveNumericToken(inMatch[1]);
      const unit = inMatch[2].toLowerCase();
      if (n !== null) baseDate = addInterval(todayMidnight, n, unit);
    }
  }

  // 5b. "N days/weeks/months from now/today" — e.g. "3 weeks from now"
  if (!baseDate) {
    const fromNowMatch = stripped.match(
      new RegExp(
        `\\b${numWord}\\s+${unitWord}\\s+(?:from\\s+(?:now|today|this\\s+point)|out|ahead|later|down\\s+the\\s+(?:road|line))\\b`,
        "i",
      ),
    );
    if (fromNowMatch) {
      const n = resolveNumericToken(fromNowMatch[1]);
      const unit = fromNowMatch[2].toLowerCase();
      if (n !== null) baseDate = addInterval(todayMidnight, n, unit);
    }
  }

  // 5c. "after N days/weeks/months"
  if (!baseDate) {
    const afterMatch = stripped.match(
      new RegExp(
        `\\b(?:after|in\\s+about|about)\\s+${numWord}\\s+${unitWord}\\b`,
        "i",
      ),
    );
    if (afterMatch) {
      const n = resolveNumericToken(afterMatch[1]);
      const unit = afterMatch[2].toLowerCase();
      if (n !== null) baseDate = addInterval(todayMidnight, n, unit);
    }
  }

  // 5d. "N days/weeks/months away/out" (colloquial)
  if (!baseDate) {
    const awayMatch = stripped.match(
      new RegExp(`\\b${numWord}\\s+${unitWord}\\s+away\\b`, "i"),
    );
    if (awayMatch) {
      const n = resolveNumericToken(awayMatch[1]);
      const unit = awayMatch[2].toLowerCase();
      if (n !== null) baseDate = addInterval(todayMidnight, n, unit);
    }
  }

  // 6. "next/this" weekday
  if (!baseDate) {
    const nextWdMatch = lowered.match(
      /\bnext\s+(sunday|sun|monday|mon|tuesday|tue|tues|wednesday|wed|thursday|thu|thur|thurs|friday|fri|saturday|sat)\b/,
    );
    if (nextWdMatch) baseDate = nextWeekday(weekdayMap[nextWdMatch[1]], "next");
  }
  if (!baseDate) {
    const thisWdMatch = lowered.match(
      /\bthis\s+(sunday|sun|monday|mon|tuesday|tue|tues|wednesday|wed|thursday|thu|thur|thurs|friday|fri|saturday|sat)\b/,
    );
    if (thisWdMatch) baseDate = nextWeekday(weekdayMap[thisWdMatch[1]], "this");
  }
  if (!baseDate) {
    const bareWdMatch = lowered.match(
      /\b(sunday|sun|monday|mon|tuesday|tue|tues|wednesday|wed|thursday|thu|thur|thurs|friday|fri|saturday|sat)\b/,
    );
    if (bareWdMatch)
      baseDate = nextWeekday(weekdayMap[bareWdMatch[1]], "plain");
  }

  // 7a. "next week/month/year"
  if (!baseDate && /\bnext\s+week\b/.test(lowered))
    baseDate = addInterval(todayMidnight, 1, "week");
  if (!baseDate && /\bnext\s+month\b/.test(lowered))
    baseDate = addInterval(todayMidnight, 1, "month");
  if (!baseDate && /\bnext\s+year\b/.test(lowered))
    baseDate = addInterval(todayMidnight, 1, "year");

  // 7b. "this weekend" / "weekend"
  if (!baseDate && /\bthis\s+weekend\b/.test(lowered)) {
    baseDate = nextWeekday(6, "this");
  }
  if (!baseDate && /\bweekend\b/.test(lowered)) {
    baseDate = nextWeekday(6, "plain");
  }

  // 8. end/beginning of month
  if (!baseDate && /\bend\s+of\s+(the\s+)?month\b/.test(lowered)) {
    baseDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  }
  if (!baseDate && /\b(beginning|start)\s+of\s+next\s+month\b/.test(lowered)) {
    baseDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  }
  if (
    !baseDate &&
    /\b(beginning|start)\s+of\s+(the\s+)?month\b/.test(lowered)
  ) {
    baseDate = new Date(now.getFullYear(), now.getMonth(), 1);
  }

  // 9. Native Date parse last-resort
  if (!baseDate) {
    const parsed = new Date(input);
    if (!Number.isNaN(parsed.getTime())) {
      baseDate = parsed;
      if (!input.match(/\d{1,2}:\d{2}|\d{1,2}\s*(am|pm)/i)) {
        baseDate.setHours(0, 0, 0, 0);
      }
    }
  }

  if (!baseDate) {
    baseDate = startOfTomorrow();
    dateUnderstood = false;
  }

  // ── Time detection ──────────────────────────────────────────────────────────

  let hour = 18;
  let minute = 0;
  let timeUnderstood = false;

  if (explicitTime) {
    hour = explicitTime.hour;
    minute = explicitTime.minute;
    timeUnderstood = true;
  }

  if (!timeUnderstood && /\bnoon\b/.test(lowered)) {
    hour = 12;
    minute = 0;
    timeUnderstood = true;
  }
  if (!timeUnderstood && /\bmidnight\b/.test(lowered)) {
    hour = 0;
    minute = 0;
    timeUnderstood = true;
  }

  // AM/PM: "7pm", "7:30pm", "7 pm", "930am", "7p"
  if (!timeUnderstood) {
    const ampmMatch = lowered.match(
      /\b(\d{1,2})(?::?(\d{2}))?\s*(am|pm|a|p)\b/,
    );
    if (ampmMatch) {
      let h = Number(ampmMatch[1]);
      const m = Number(ampmMatch[2] ?? 0);
      const meridiem = ampmMatch[3].startsWith("p") ? "pm" : "am";
      if (meridiem === "pm" && h < 12) h += 12;
      if (meridiem === "am" && h === 12) h = 0;
      hour = h;
      minute = m;
      timeUnderstood = true;
    }
  }

  // 24h with "h": "19h30", "19h"
  if (!timeUnderstood) {
    const hMatch = lowered.match(/\b([01]?\d|2[0-3])h(\d{2})?\b/);
    if (hMatch) {
      hour = Number(hMatch[1]);
      minute = Number(hMatch[2] ?? 0);
      timeUnderstood = true;
    }
  }

  // 24h colon: "19:30"
  if (!timeUnderstood) {
    const colonMatch = lowered.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (colonMatch) {
      hour = Number(colonMatch[1]);
      minute = Number(colonMatch[2]);
      timeUnderstood = true;
    }
  }

  // Fuzzy time-of-day words
  if (!timeUnderstood) {
    if (/\bearly\s+morning\b/.test(lowered)) {
      hour = 7;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bmorning\b/.test(lowered)) {
      hour = 10;
      minute = 0;
      timeUnderstood = true;
    } else if (/\blunch\b/.test(lowered)) {
      hour = 12;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bafternoon\b/.test(lowered)) {
      hour = 15;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bhappy\s+hour\b/.test(lowered)) {
      hour = 17;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bevening\b/.test(lowered)) {
      hour = 18;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bdinner\b/.test(lowered)) {
      hour = 19;
      minute = 0;
      timeUnderstood = true;
    } else if (/\blate\s+night\b/.test(lowered)) {
      hour = 22;
      minute = 0;
      timeUnderstood = true;
    } else if (/\bnight\b/.test(lowered)) {
      hour = 20;
      minute = 0;
      timeUnderstood = true;
    }
  }

  // ── Assemble ────────────────────────────────────────────────────────────────

  const normalized = new Date(baseDate);
  normalized.setHours(hour, minute, 0, 0);

  let preview = `Interpreted as: ${formatDisplayDateTime(normalized)}`;
  if (!dateUnderstood) {
    preview = `Couldn't understand date. Using ${formatDisplayDateTime(normalized)}.`;
  } else if (!timeUnderstood) {
    preview = `Time not specified — defaulting to 6 PM: ${formatDisplayDateTime(normalized)}.`;
  }

  return {
    formatted: formatDateTime(normalized),
    displayFormatted: formatDisplayDateTime(normalized),
    preview,
    dateUnderstood,
    timeUnderstood,
  };
}

// ─── Seed data ────────────────────────────────────────────────────────────────

function seedEvents(): AppEvent[] {
  return sortEvents([
    {
      id: 1,
      title: "Party at Yann & Agatha\u2019s",
      time: "2026-09-26 18:00",
      location: "45 9e Avenue",
      attendeesNames: ["Yann", "Agatha", "Sam", "Leah"],
      description: "Casual evening with food, music, and a few backyard games.",
      dressCode: "Casual",
      bring: "A drink or snack to share",
      host: "Yann & Agatha",
      photoUrl:
        "https://images.unsplash.com/photo-1511578314322-379afb476865?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/party-details",
      chatMessages: [],
    },
    {
      id: 2,
      title: "Graduation Ceremony",
      time: "2026-05-31 17:00",
      location: "McGill University",
      attendeesNames: ["Yann", "Agatha", "Mom", "Dad", "Sarah"],
      description: "Ceremony followed by family photos and dinner afterwards.",
      dressCode: "Smart casual",
      bring: "Tickets and camera",
      host: "McGill",
      photoUrl:
        "https://images.unsplash.com/photo-1523050854058-8df90110c9f1?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/graduation",
      chatMessages: [],
    },
    {
      id: 3,
      title: "Football Tournament",
      time: "2026-07-26 12:00",
      location: "Local Field",
      attendeesNames: ["Yann", "Mike", "Chris"],
      description: "Fundraising tournament with games, snacks, and prizes.",
      dressCode: "Athletic wear",
      bring: "Water bottle and cleats",
      host: "Yann",
      photoUrl:
        "https://images.unsplash.com/photo-1508098682722-e99c643e7485?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/football-tournament",
      chatMessages: [],
    },
    {
      id: 4,
      title: "Yanna and Mac Wedding",
      time: "2026-08-15 15:00",
      location: "Mock Venue",
      attendeesNames: ["Yann", "Agatha", "Alex"],
      description:
        "Wedding ceremony followed by cocktails, dinner, and dancing.",
      dressCode: "Formal",
      bring: "Your best dance moves",
      host: "Yanna and Mac",
      photoUrl:
        "https://images.unsplash.com/photo-1519225421980-715cb0215aed?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/yanna-mac-wedding",
      chatMessages: [],
    },
    {
      id: 5,
      title: "Dedrick Golf Tournament",
      time: "2026-08-13 10:00",
      location: "Mock Golf Club",
      attendeesNames: ["Yann", "Dedrick", "Chris"],
      description:
        "A full day of golf, laughs, and a relaxed post-round hangout.",
      dressCode: "Golf casual",
      bring: "Clubs and sunscreen",
      host: "Dedrick",
      photoUrl:
        "https://images.unsplash.com/photo-1535131749006-b7f58c99034b?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/dedrick-golf",
      chatMessages: [],
    },
    {
      id: 6,
      title: "Loic and Sandrine Wedding",
      time: "2026-11-14 16:00",
      location: "Mock Reception Hall",
      attendeesNames: ["Yann", "Agatha", "Leah"],
      description: "Ceremony and reception celebrating Loic and Sandrine.",
      dressCode: "Formal",
      bring: "A warm layer for the evening",
      host: "Loic and Sandrine",
      photoUrl:
        "https://images.unsplash.com/photo-1519741497674-611481863552?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/loic-sandrine-wedding",
      chatMessages: [],
    },
    {
      id: 7,
      title: "Queen's Flag Football Tournament",
      time: "2025-07-16 11:00",
      location: "Queen's University",
      attendeesNames: ["Yann", "Mike", "Sarah"],
      description:
        "A competitive and fun alumni-style flag football tournament.",
      dressCode: "Athletic wear",
      bring: "Cleats and water bottle",
      host: "Queen's",
      photoUrl:
        "https://images.unsplash.com/photo-1517466787929-bc90951d0974?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/queens-flag-football",
      chatMessages: [],
    },
    {
      id: 8,
      title: "Loic surprise birthday party",
      time: "2026-04-17 19:00",
      lot
      attendeesNames: ["Yann", "Sandrine", "Leah"],
      description:
        "A surprise evening celebration with drinks, food, and friends.",
      dressCode: "Casual",
      bring: "Keep the surprise secret",
      host: "Sandrine",
      photoUrl:
        "https://images.unsplash.com/photo-1464349095431-e9a21285b5f3?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/loic-surprise-party",
      chatMessages: [],
    },
    {
      id: 9,
      title: "Switch Mentality Mixer",
      time: "2026-04-17 18:30",
      location: "130 Downes",
      attendeesNames: ["Yann", "Jared", "Maya"],
      description:
        "An energetic evening mixer focused on conversation, networking, and a fresh mindset.",
      dressCode: "Smart casual",
      bring: "A good vibe and your phone",
      host: "Switch Mentality",
      photoUrl:
        "https://images.unsplash.com/photo-1511578314322-379afb476865?auto=format&fit=crop&w=1200&q=80",
      linkUrl: "https://example.com/switch-mentality-mixer",
      chatMessages: [],
    },
  ]);
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function EventMedia({ event }: { event: AppEvent }) {
  const handleOpenLink = async () => {
    if (!event?.linkUrl) return;
    try {
      await Linking.openURL(event.linkUrl);
    } catch (err) {
      console.warn("Could not open link", err);
    }
  };

  if (!event?.photoUrl && !event?.linkUrl) return null;

  return (
    <View style={styles.mediaBlock}>
      {event?.photoUrl ? (
        <Image
          source={{ uri: event.photoUrl }}
          style={styles.eventImage}
          resizeMode="cover"
        />
      ) : null}
      {event?.linkUrl ? (
        <TouchableOpacity style={styles.linkButton} onPress={handleOpenLink}>
          <Text style={styles.linkButtonText}>Open event link</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

function EventCardContent({
  event,
  preview = false,
  centered = false,
}: {
  event: AppEvent;
  preview?: boolean;
  centered?: boolean;
}) {
  return (
    <View
      style={[
        preview ? styles.cardPreviewContent : styles.cardMainContent,
        centered && styles.cardMainContentCentered,
      ]}
    >
      <Text style={styles.title}>{event.title}</Text>
      <Text style={styles.text}>{event.displayTime || event.time}</Text>
      <Text style={styles.text}>{event.location}</Text>
    </View>
  );
}

function EventDetailsContent({ event }: { event: AppEvent | null }) {
  if (!event) return null;

  return (
    <View style={styles.detailContentWrap}>
      <EventMedia event={event} />
      <Text style={styles.detailLabel}>Description</Text>
      <Text style={styles.detailText}>{event.description}</Text>
      <Text style={styles.detailLabel}>Dress code</Text>
      <Text style={styles.detailText}>{event.dressCode}</Text>
      <Text style={styles.detailLabel}>What to bring</Text>
      <Text style={styles.detailText}>{event.bring}</Text>
      <Text style={styles.detailLabel}>Host</Text>
      <Text style={styles.detailText}>{event.host}</Text>
    </View>
  );
}

// Read-only "Event wall" shown inside the expanded inline detail card on
// HomeFeed. This intentionally has no input — users can see what's been
// posted (text, photos, files) without needing to open a second window.
// The full chatroom (with input) still lives in the EventDetailsModal that
// the ListView opens.
//
// The wall and the chatroom share the same backing table (event_messages),
// so anything posted in the chatroom shows up here too. We re-fetch each
// time the expanded card switches events and also expose a lightweight
// poll so the wall picks up fresh chatroom posts without forcing a
// full app refresh.
function EventWall({ event }: { event: AppEvent | null }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!event || !event.backendId) {
      setMessages([]);
      return;
    }
    const load = async () => {
      try {
        const fresh = await listEventMessages(event.backendId!);
        if (cancelled) return;
        setMessages(fresh as ChatMessage[]);
      } catch (err) {
        if (cancelled) return;
        // eslint-disable-next-line no-console
        console.warn("EventWall listEventMessages failed:", err);
      }
    };
    // Initial fetch + light polling so chatroom posts (made in the
    // EventDetailsModal opened from ListView) show up on the wall while
    // the user has the inline card expanded. The interval is cleared on
    // unmount or when the event switches.
    load();
    const intervalId = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [event?.backendId]);

  if (!event) return null;

  return (
    <View style={styles.eventWallWrap}>
      <Text style={styles.eventWallTitle}>Event wall</Text>
      {messages.length === 0 ? (
        <Text style={styles.eventWallEmpty}>Nothing posted yet.</Text>
      ) : (
        messages.map((message) => (
          <View key={message.id} style={styles.eventWallPost}>
            <Text style={styles.eventWallAuthor}>{message.author}</Text>
            {message.text ? (
              <Text style={styles.eventWallText}>{message.text}</Text>
            ) : null}
            {message.photoUrl ? (
              <Text style={styles.eventWallAttachment}>
                📷 {message.photoUrl}
              </Text>
            ) : null}
            {message.fileUrl ? (
              <Text style={styles.eventWallAttachment}>
                📎 {message.fileUrl}
              </Text>
            ) : null}
            <Text style={styles.eventWallTimestamp}>{message.createdAt}</Text>
          </View>
        ))
      )}
    </View>
  );
}

function AttendBadge({
  event,
  participantName,
  onConfirmAttendance,
  onOpenNames,
  onBlinkCard,
  size = ATTENDEE_SIZE,
  compact = false,
}: {
  event: AppEvent;
  participantName: string;
  onConfirmAttendance?: (event: AppEvent) => void;
  onOpenNames?: () => void;
  onBlinkCard?: () => void;
  size?: number;
  compact?: boolean;
}) {
  const alreadyGoing = !!event?.attendeesNames?.some((name) =>
    isSamePerson(name, participantName),
  );
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interactionState = useRef<"idle" | "holding" | "confirmed" | "locked">(
    "idle",
  );
  const [holdStarted, setHoldStarted] = useState(false);

  const holdProgress = useSharedValue(0);
  const confirmedRingScale = useSharedValue(alreadyGoing ? 1 : 0.92);
  const badgeScale = useSharedValue(1);
  const glowOpacity = useSharedValue(0);

  useEffect(() => {
    confirmedRingScale.value = alreadyGoing ? 1 : 0.92;
    holdProgress.value = 0;
    badgeScale.value = 1;
    glowOpacity.value = 0;
    setHoldStarted(false);
    interactionState.current = "idle";

    return () => {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
    };
  }, [
    event?.id,
    alreadyGoing,
    confirmedRingScale,
    holdProgress,
    badgeScale,
    glowOpacity,
  ]);

  const confirmAttendance = async () => {
    if (!event || alreadyGoing) return;

    await onConfirmAttendance?.(event);
    onBlinkCard?.();

    interactionState.current = "locked";
    setHoldStarted(false);
    holdProgress.value = 0;

    badgeScale.value = 0.9;
    badgeScale.value = withSequence(
      withTiming(1.08, { duration: 120 }),
      withTiming(0.97, { duration: 110 }),
      withSpring(1, { damping: 10, stiffness: 240 }),
    );

    confirmedRingScale.value = 0.8;
    confirmedRingScale.value = withSpring(1, { damping: 7, stiffness: 340 });

    glowOpacity.value = 1;
    glowOpacity.value = withTiming(0, { duration: 980 });

    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      console.warn("Haptics unavailable", err);
    }
  };

  const startHold = () => {
    if (!event || alreadyGoing) return;
    if (interactionState.current !== "idle") return;

    interactionState.current = "holding";
    setHoldStarted(true);

    holdProgress.value = 0;
    holdProgress.value = withTiming(1, { duration: HOLD_DURATION_MS + 120 });

    holdTimerRef.current = setTimeout(() => {
      interactionState.current = "confirmed";
      confirmAttendance();
    }, HOLD_DURATION_MS);
  };

  const endHold = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    if (interactionState.current === "holding") {
      holdProgress.value = withTiming(0, { duration: 280 });
      setHoldStarted(false);
      interactionState.current = "idle";
      return;
    }

    if (
      interactionState.current === "locked" ||
      interactionState.current === "confirmed"
    ) {
      setHoldStarted(false);
      holdProgress.value = 0;
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = setTimeout(() => {
        interactionState.current = "idle";
        unlockTimerRef.current = null;
      }, UNLOCK_DELAY_MS);
    }
  };

  const outerStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.value }],
  }));

  const outlineStyle = useAnimatedStyle(() => ({
    borderColor: alreadyGoing
      ? "rgba(147, 197, 253, 0.95)"
      : `rgba(147, 197, 253, ${0.22 + holdProgress.value * 0.73})`,
    borderWidth: 2 + holdProgress.value * 1.5,
    transform: [{ scale: confirmedRingScale.value }],
  }));

  const glowStyle = useAnimatedStyle(() => ({
    opacity: glowOpacity.value,
  }));

  const holdBadgeHintStyle = useAnimatedStyle(() => ({
    opacity: holdProgress.value,
    transform: [{ translateY: 4 * (1 - holdProgress.value) }],
  }));

  return (
    <Animated.View
      style={[
        styles.attendeeBadgeWrap,
        compact && styles.attendeeBadgeWrapCompact,
        { width: size, height: size, borderRadius: size / 2 },
        outerStyle,
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.attendeeGlow,
          { width: size, height: size, borderRadius: size / 2 },
          glowStyle,
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.attendeeOutline,
          { width: size, height: size, borderRadius: size / 2 },
          outlineStyle,
        ]}
      />
      <Pressable
        style={[
          styles.attendeeBadgeContent,
          { width: size - 8, height: size - 8, borderRadius: (size - 8) / 2 },
        ]}
        onPress={onOpenNames}
        onPressIn={startHold}
        onPressOut={endHold}
      >
        <Text
          style={[
            styles.attendeeCountNumber,
            compact && styles.attendeeCountNumberCompact,
          ]}
        >
          {countLabel(event)}
        </Text>
      </Pressable>
      {!compact && !alreadyGoing && holdStarted ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.holdBadgeHintWrap, holdBadgeHintStyle]}
        >
          <Text style={styles.holdBadgeHint}>Hold</Text>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

// ─── Backend → AppEvent mapper ────────────────────────────────────────────────
// Single source of truth for shaping a Supabase `events` row (with the
// `event_attendees(profiles(...))` join) into the local `AppEvent` model.
// Used by both `handleJoin` (full refresh after login) and `addEvent`
// (refresh after a new event is persisted to the backend).
function mapBackendEventToAppEvent(event: any): AppEvent {
  return ensureEventExtras({
    // Local numeric id (one-way hash of the backend uuid) — used everywhere
    // the existing UI code expects a number for sorting, keys, etc.
    id: Math.abs(
      String(event.id)
        .split("")
        .reduce((acc: number, char: string) => acc + char.charCodeAt(0), 0),
    ),
    // Original backend id, preserved so joinEvent / leaveEvent can target
    // the real DB row (joinEvent expects a string event id).
    backendId: String(event.id),
    title: event.title,
    time: String(event.time).slice(0, 16).replace("T", " "),
    displayTime: formatDisplayDateTime(new Date(event.time)),
    location: event.location || "TBD",
    attendeesNames:
      event.event_attendees
        ?.map((row: any) => row.profiles?.display_name)
        .filter(Boolean) ?? [],
    description: event.description || "",
    dressCode: event.dress_code || "",
    bring: event.bring || "",
    host: event.host_name || "",
    creatorName: event.host_name || "",
    photoUrl: event.photo_url || "",
    linkUrl: event.link_url || "",
    chatMessages: [],
  });
}

// ─── App root ─────────────────────────────────────────────────────────────────

export default function App() {
  const [screen, setScreen] = useState<
    "entry" | "loading" | "home" | "create" | "list"
  >("entry");
  const [participantName, setParticipantName] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [events, setEvents] = useState<AppEvent[]>(
    seedEvents().map((event) => ensureEventExtras(event)),
  );
  // Logged-in user returned from loginWithCode. Holds at minimum an `id`
  // (the backend profile id) — needed when calling joinEvent / similar
  // backend mutations that require the caller's identity.
  const [currentUser, setCurrentUser] = useState<{ id: string } | null>(null);

  const handleJoin = async () => {
    if (!participantName.trim() || !roomCode.trim()) return;
    try {
      setScreen("loading");
      const loginResult = await loginWithCode(participantName, roomCode);
      console.log("Logged in:", loginResult);
      // Persist the logged-in profile so attendance / join / create calls
      // have an id. login_with_code is an RPC that returns whatever the
      // SQL function returns — we accept several shapes so the UI keeps
      // working if the function evolves.
      const r: any = loginResult;
      const resolvedId =
        typeof r === "string"
          ? r
          : Array.isArray(r)
            ? (r[0]?.id ?? r[0]?.user_id ?? null)
            : (r?.id ?? r?.user?.id ?? r?.profile?.id ?? r?.user_id ?? null);
      if (resolvedId) {
        setCurrentUser({ id: String(resolvedId) });
      } else {
        console.warn("Could not resolve user id from loginResult:", r);
      }
      const backendEvents = await listAlphaEvents();
      console.log("Alpha events:", backendEvents);
      const mappedEvents = backendEvents.map(mapBackendEventToAppEvent);
      setEvents(sortEvents(mappedEvents));
      setScreen("home");
    } catch (err) {
      console.error("Login failed", err);
      setScreen("entry");
    }
  };

  const addEvent = async (event: AppEvent) => {
    // Optimistic local insert so the UI feels instant.
    setEvents((prev) => sortEvents([...prev, ensureEventExtras(event)]));
    setScreen("home");

    // Persist the new event to Supabase. Without this, the row never
    // hits the DB and the event vanishes on next sign-in (which is what
    // the user reported: "events are not staying when created and
    // signing off"). We re-fetch listAlphaEvents afterwards so local
    // state matches DB truth (including the canonical id, host_id, etc.).
    try {
      // The local `event.time` is "YYYY-MM-DD HH:mm". Supabase wants ISO
      // 8601 (with a 'T'), so we hand it back here.
      const isoTime =
        event.time && event.time.includes(" ")
          ? event.time.replace(" ", "T")
          : event.time;
      const created = await createAlphaEvent({
        title: event.title,
        time: isoTime,
        location: event.location,
        description: event.description,
        dress_code: event.dressCode,
        bring: event.bring,
        host_name: event.host,
        host_id: currentUser?.id ?? null,
        photo_url: event.photoUrl,
        link_url: event.linkUrl,
      });
      console.log("Event created on backend:", created);

      // Pull fresh truth from the DB so the new event has its real id and
      // any RLS-derived fields the UI might rely on later.
      await refreshEvents();
    } catch (err) {
      console.error("createAlphaEvent failed", err);
    }
  };

  const updateEvent = (updatedEvent: AppEvent) => {
    setEvents((prev) =>
      sortEvents(
        prev.map((e) =>
          e.id === updatedEvent.id ? ensureEventExtras(updatedEvent) : e,
        ),
      ),
    );
  };

  // Pulls the canonical event list from Supabase and replaces local state.
  // Call after any backend mutation (create / delete / join / leave) so the
  // UI reflects DB truth and we don't get drift between optimistic state
  // and what the server actually has.
  const refreshEvents = async () => {
    try {
      const backendEvents = await listAlphaEvents();
      setEvents(sortEvents(backendEvents.map(mapBackendEventToAppEvent)));
    } catch (err) {
      console.error("refreshEvents failed", err);
    }
  };

  // Realtime: subscribe to `event_attendees` changes so any join / leave
  // (from this device or another) immediately re-pulls the event list and
  // updates the attendee badges across the whole UI. Re-subscribes when
  // the logged-in user changes; tears down on logout / unmount.
  useEffect(() => {
    if (!currentUser?.id) return;
    const channel = supabase
      .channel("event-attendees-realtime")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "event_attendees",
        },
        async () => {
          try {
            const freshEvents = await listAlphaEvents();
            setEvents(sortEvents(freshEvents.map(mapBackendEventToAppEvent)));
          } catch (err) {
            console.warn("Realtime attendance refresh failed:", err);
          }
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUser?.id]);

  const removeFromView = async (id: number) => {
    // Find the event before we drop it locally so we can grab its
    // backendId for the deleteAlphaEvent call.
    const target = events.find((e) => e.id === id);

    // Optimistic local removal so the UI feels instant.
    setEvents((prev) => prev.filter((e) => e.id !== id));

    // Persist the cancel/delete on the backend.
    if (target?.backendId) {
      try {
        await deleteAlphaEvent(target.backendId);
      } catch (err) {
        console.error("deleteAlphaEvent failed", err);
      }
      // Pull fresh truth from the DB so we drop any cached stale rows.
      refreshEvents();
    }
  };

  const displayParticipantName = participantName.trim() || "You";

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>
        {screen === "entry" ? (
          <EntryScreen
            name={participantName}
            setName={setParticipantName}
            code={roomCode}
            setCode={setRoomCode}
            onJoin={handleJoin}
          />
        ) : screen === "loading" ? (
          <LoadingScreen />
        ) : screen === "home" ? (
          <HomeFeed
            events={events}
            participantName={displayParticipantName}
            currentUserId={currentUser?.id ?? null}
            goToCreate={() => setScreen("create")}
            goToList={() => setScreen("list")}
            onUpdate={updateEvent}
            onRemove={removeFromView}
            onRefresh={refreshEvents}
          />
        ) : screen === "create" ? (
          <CreateEvent
            onCreate={addEvent}
            goBack={() => setScreen("home")}
            participantName={displayParticipantName}
          />
        ) : (
          <ListView
            events={events}
            participantName={displayParticipantName}
            currentUserId={currentUser?.id ?? null}
            goBack={() => setScreen("home")}
            goHomeToUpcoming={() => setScreen("home")}
            onRemove={removeFromView}
            onUpdate={updateEvent}
            onRefresh={refreshEvents}
          />
        )}
      </View>
    </GestureHandlerRootView>
  );
}

// ─── Screens ──────────────────────────────────────────────────────────────────

function EntryScreen({
  name,
  setName,
  code,
  setCode,
  onJoin,
}: {
  name: string;
  setName: (v: string) => void;
  code: string;
  setCode: (v: string) => void;
  onJoin: () => void;
}) {
  return (
    <View style={styles.container}>
      <Text style={styles.entryTitle}>Welcome to GenZab!</Text>
      <Text style={styles.entrySubtitle}>
        Someone wants to spend time with you.
      </Text>
      <TextInput
        style={styles.input}
        placeholder="Name"
        placeholderTextColor="#888"
        value={name}
        onChangeText={setName}
      />
      <TextInput
        style={styles.input}
        placeholder="Code"
        placeholderTextColor="#888"
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
      />
      <TouchableOpacity style={styles.button} onPress={onJoin}>
        <Text style={styles.buttonText}>Enter</Text>
      </TouchableOpacity>
    </View>
  );
}

function LoadingScreen() {
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#4CAF50" />
      <Text style={styles.loadingText}>Uploading your life...</Text>
    </View>
  );
}

function HomeFeed({
  events,
  participantName,
  currentUserId,
  goToCreate,
  goToList,
  onUpdate,
  onRemove,
  onRefresh,
}: {
  events: AppEvent[];
  participantName: string;
  currentUserId: string | null;
  goToCreate: () => void;
  goToList: () => void;
  onUpdate: (e: AppEvent) => void;
  onRemove: (id: number) => void;
  onRefresh: () => Promise<void> | void;
}) {
  const [index, setIndex] = useState(getLandingIndex(events));
  const [titlePressed, setTitlePressed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [namesModalOpen, setNamesModalOpen] = useState(false);
  const [attendanceAnimating, setAttendanceAnimating] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);

  const forwardX = useSharedValue(0);
  const backwardPreviewX = useSharedValue(-width);
  const scale = useSharedValue(1);
  const enterTranslateY = useSharedValue(12);
  const enterScale = useSharedValue(0.985);
  const badgeOpacity = useSharedValue(1);
  const expandProgress = useSharedValue(0);
  const cardFlashOpacity = useSharedValue(0);
  const pulseScale = useSharedValue(1);
  const pulseGlow = useSharedValue(0.24);

  const landingIndex = getLandingIndex(events);

  useEffect(() => {
    pulseScale.value = withRepeat(
      withTiming(1.035, { duration: 1700, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    pulseGlow.value = withRepeat(
      withTiming(0.48, { duration: 1700, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
  }, [pulseScale, pulseGlow]);

  useEffect(() => {
    setIndex((prev) => Math.min(prev, Math.max(events.length - 1, 0)));
  }, [events.length]);

  useEffect(() => {
    forwardX.value = 0;
    backwardPreviewX.value = -width;
    badgeOpacity.value = 1;
    expandProgress.value = 0;
    cardFlashOpacity.value = 0;
    enterTranslateY.value = 0;
    enterScale.value = 1;
    setExpanded(false);
    setAttendanceAnimating(false);
    setNamesModalOpen(false);
    setIsTransitioning(false);
  }, [
    index,
    participantName,
    enterTranslateY,
    enterScale,
    forwardX,
    backwardPreviewX,
    badgeOpacity,
    expandProgress,
    cardFlashOpacity,
  ]);

  useEffect(() => {
    expandProgress.value = withTiming(expanded ? 1 : 0, { duration: 220 });
  }, [expanded, expandProgress]);

  const safeIndex =
    events.length === 0 ? 0 : Math.min(index, Math.max(events.length - 1, 0));
  const currentEvent = events[safeIndex];
  const nextEvent =
    safeIndex < events.length - 1 ? events[safeIndex + 1] : null;
  const prevEvent = safeIndex > 0 ? events[safeIndex - 1] : null;
  const attendanceConfirmed = !!currentEvent?.attendeesNames?.some((name) =>
    isSamePerson(name, participantName),
  );
  const currentUserOwnsEvent =
    !!currentEvent?.creatorName &&
    isSamePerson(currentEvent.creatorName, participantName);

  const swipeGestureThreshold = 70;
  const swipeVelocityThreshold = 700;

  const finishSwipeTransition = (direction: "next" | "prev") => {
    setIndex((prev) => {
      if (direction === "next") return Math.min(prev + 1, events.length - 1);
      if (direction === "prev") return Math.max(prev - 1, 0);
      return prev;
    });
  };

  const animateToNext = () => {
    if (!nextEvent || isTransitioning) return;
    setIsTransitioning(true);
    badgeOpacity.value = withTiming(0, { duration: 140 });
    forwardX.value = withTiming(
      -width * 1.05,
      { duration: 320 },
      (finished) => {
        if (finished) runOnJS(finishSwipeTransition)("next");
      },
    );
  };

  const animateToPrev = () => {
    if (!prevEvent || isTransitioning) return;
    setIsTransitioning(true);
    badgeOpacity.value = withTiming(0, { duration: 140 });
    backwardPreviewX.value = -width;
    backwardPreviewX.value = withTiming(0, { duration: 320 }, (finished) => {
      if (finished) runOnJS(finishSwipeTransition)("prev");
    });
  };

  const collapseThenSwipe = (direction: "next" | "prev") => {
    if (isTransitioning) return;
    setExpanded(false);
    badgeOpacity.value = withTiming(0, { duration: 120 });
    setTimeout(() => {
      if (direction === "next" && nextEvent) {
        animateToNext();
      } else if (direction === "prev" && prevEvent) {
        animateToPrev();
      } else {
        badgeOpacity.value = withTiming(1, { duration: 180 });
        pulseEdgeCard();
      }
    }, 180);
  };

  const pulseEdgeCard = () => {
    scale.value = 0.97;
    scale.value = withSequence(
      withTiming(1.015, { duration: 110 }),
      withTiming(0.992, { duration: 120 }),
      withTiming(1, { duration: 150 }),
    );
  };

  const blinkCard = () => {
    cardFlashOpacity.value = withSequence(
      withTiming(0.92, { duration: 90 }),
      withTiming(0.08, { duration: 110 }),
      withTiming(0.82, { duration: 95 }),
      withTiming(0, { duration: 150 }),
    );
  };

  const gestureHandler = (event: any) => {
    const x = event.nativeEvent.translationX;
    if (isTransitioning) return;
    if (expanded) {
      if (Math.abs(x) > 6) setExpanded(false);
      return;
    }
    if (x < 0) {
      forwardX.value = x;
      backwardPreviewX.value = -width;
    } else {
      forwardX.value = 0;
      if (prevEvent) {
        const limited = Math.min(Math.max(x, 0), width);
        backwardPreviewX.value = -width + limited;
      }
    }
  };

  const resetSwipe = () => {
    forwardX.value = withSpring(0, { damping: 20, stiffness: 220 });
    backwardPreviewX.value = withSpring(-width, {
      damping: 20,
      stiffness: 220,
    });
  };

  const onGestureEnd = (event: any) => {
    const { translationX, velocityX } = event.nativeEvent;
    const wantsNext =
      translationX < -swipeGestureThreshold ||
      velocityX < -swipeVelocityThreshold;
    const wantsPrev =
      translationX > swipeGestureThreshold ||
      velocityX > swipeVelocityThreshold;

    if (expanded) {
      if (wantsNext) collapseThenSwipe("next");
      else if (wantsPrev) collapseThenSwipe("prev");
      return;
    }

    if (wantsNext && nextEvent) animateToNext();
    else if (wantsPrev && prevEvent) animateToPrev();
    else if ((wantsNext && !nextEvent) || (wantsPrev && !prevEvent)) {
      resetSwipe();
      pulseEdgeCard();
    } else {
      resetSwipe();
    }
  };

  const confirmAttendance = async (eventToUpdate: AppEvent) => {
    if (!eventToUpdate) return;
    const alreadyIncluded = eventToUpdate.attendeesNames.some((name) =>
      isSamePerson(name, participantName),
    );
    if (alreadyIncluded) {
      setExpanded(true);
      return;
    }
    const updated = {
      ...eventToUpdate,
      attendeesNames: uniqueAttendees([
        ...eventToUpdate.attendeesNames,
        participantName,
      ]),
    };
    setAttendanceAnimating(true);
    onUpdate(updated);
    // Persist the join on the backend. joinEvent expects the original
    // Supabase event uuid (string), not the local numeric hash, so we
    // use backendId. NOTE: we deliberately don't refresh from the DB
    // here — listAlphaEvents joins on profiles.display_name and filters
    // out rows where it's null, which can hide the just-joined user
    // and make the optimistic update flicker away. The local update is
    // already correct; the next sign-in pulls authoritative state.
    if (currentUserId && eventToUpdate.backendId) {
      try {
        await joinEvent(eventToUpdate.backendId, currentUserId);
      } catch (err) {
        console.error("joinEvent failed", err);
      }
    }
    scale.value = withSequence(
      withTiming(0.95, { duration: 90 }),
      withTiming(1.055, { duration: 120 }),
      withTiming(0.985, { duration: 130 }),
      withSpring(1, { damping: 12, stiffness: 220 }),
    );
    setTimeout(() => {
      setExpanded(true);
      setAttendanceAnimating(false);
    }, 220);
  };

  const removeAttendance = async (eventToUpdate: AppEvent) => {
    if (!eventToUpdate) return;
    const updated = {
      ...eventToUpdate,
      attendeesNames: eventToUpdate.attendeesNames.filter(
        (name) => !isSamePerson(name, participantName),
      ),
    };
    onUpdate(updated);
    // Persist the un-attend on the backend. No refresh: see note in
    // confirmAttendance — refresh can wipe the optimistic update if the
    // listAlphaEvents response filters out the user.
    if (currentUserId && eventToUpdate.backendId) {
      try {
        await leaveEvent(eventToUpdate.backendId, currentUserId);
      } catch (err) {
        console.error("leaveEvent failed", err);
      }
    }
  };

  const handleCardPress = () => {
    scale.value = 0.985;
    scale.value = withSpring(1, { damping: 12, stiffness: 220 });
    setExpanded((prev) => !prev);
  };

  const handleReturnToNow = () => {
    if (safeIndex === landingIndex) {
      scale.value = 0.95;
      scale.value = withSpring(1, { damping: 10, stiffness: 220 });
      return;
    }
    setIndex(landingIndex);
    resetSwipe();
  };

  const activeCardStyle = useAnimatedStyle(() => ({ opacity: 1 }));

  const animatedExpandCardStyle = useAnimatedStyle(() => {
    const progress = expandProgress.value;
    return {
      minHeight: 400 + 220 * progress,
      maxHeight: 430 + height * 0.4 * progress,
      paddingTop: 22,
      justifyContent: "flex-start" as const,
      transform: [
        { translateX: forwardX.value },
        { rotate: `${forwardX.value / 28}deg` },
        { scale: scale.value * enterScale.value },
        { translateY: enterTranslateY.value + progress * 54 },
      ],
    };
  });

  const detailsAnimatedStyle = useAnimatedStyle(() => {
    const p = expandProgress.value;
    return {
      opacity: p,
      maxHeight: height * 0.52 * p,
      transform: [{ translateY: 12 * (1 - p) }],
      marginTop: 20 * p,
    };
  });

  const nextPreviewStyle = useAnimatedStyle(() => {
    const absX = Math.min(Math.abs(forwardX.value), width);
    const progress = absX / width;
    return {
      opacity: nextEvent ? 0.32 + progress * 0.5 : 0,
      transform: [
        { scale: 0.96 + progress * 0.04 },
        { translateX: 18 - progress * 18 },
        { translateY: 8 - progress * 8 },
      ],
    };
  });

  const prevPreviewStyle = useAnimatedStyle(() => ({
    opacity: prevEvent ? 1 : 0,
    transform: [{ translateX: backwardPreviewX.value }],
  }));

  const attendeeBadgeStyle = useAnimatedStyle(() => ({
    opacity: badgeOpacity.value,
  }));

  const pulseTitleStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulseScale.value }],
    textShadowColor: `rgba(147, 197, 253, ${pulseGlow.value})`,
    textShadowRadius: 14,
  }));

  const cardFlashStyle = useAnimatedStyle(() => ({
    opacity: cardFlashOpacity.value,
  }));

  return (
    <View style={styles.container}>
      <Pressable
        onPress={handleReturnToNow}
        onPressIn={() => setTitlePressed(true)}
        onPressOut={() => setTitlePressed(false)}
        style={styles.titlePressable}
      >
        <Animated.Text
          style={[
            styles.header,
            pulseTitleStyle,
            titlePressed && styles.headerPressed,
          ]}
        >
          GenZab
        </Animated.Text>
      </Pressable>

      <View style={styles.progressTextWrap}>
        <Text style={styles.progressText}>
          {events.length ? `${safeIndex + 1} / ${events.length}` : "0 / 0"}
        </Text>
      </View>

      {events.length === 0 ? (
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>No events in your deck</Text>
          <Text style={styles.emptyText}>Create one to get started.</Text>
        </View>
      ) : (
        <View style={styles.deckStack}>
          {nextEvent && (
            <Animated.View
              key={`next-preview-${nextEvent.id}`}
              pointerEvents="none"
              style={[styles.card, styles.previewCard, nextPreviewStyle]}
            >
              <EventCardContent event={nextEvent} preview />
            </Animated.View>
          )}

          {prevEvent && (
            <Animated.View
              key={`prev-preview-${prevEvent.id}`}
              pointerEvents="none"
              style={[styles.card, styles.prevOverlayCard, prevPreviewStyle]}
            >
              <EventCardContent event={prevEvent} preview />
            </Animated.View>
          )}

          {currentEvent && (
            <PanGestureHandler
              enabled={!isTransitioning}
              onGestureEvent={gestureHandler}
              onEnded={onGestureEnd}
            >
              <Animated.View style={styles.cardWrap}>
                <Animated.View
                  style={[
                    styles.card,
                    styles.activeCard,
                    activeCardStyle,
                    animatedExpandCardStyle,
                  ]}
                >
                  <Pressable
                    onPress={isTransitioning ? undefined : handleCardPress}
                    style={
                      expanded
                        ? styles.cardContentTapAreaExpanded
                        : styles.cardContentTapAreaCollapsed
                    }
                  >
                    <EventCardContent
                      event={currentEvent}
                      centered={!expanded || attendanceAnimating}
                    />
                  </Pressable>

                  <Animated.View
                    pointerEvents="none"
                    style={[styles.cardFlashOverlay, cardFlashStyle]}
                  />

                  <View style={styles.cardBottomRight}>
                    <Animated.View style={attendeeBadgeStyle}>
                      <AttendBadge
                        event={currentEvent}
                        participantName={participantName}
                        onConfirmAttendance={confirmAttendance}
                        onOpenNames={() => setNamesModalOpen(true)}
                        onBlinkCard={blinkCard}
                        size={ATTENDEE_SIZE}
                      />
                    </Animated.View>
                  </View>

                  {!attendanceAnimating ? (
                    <Text pointerEvents="none" style={styles.holdHint}>
                      {currentUserOwnsEvent
                        ? "Your event"
                        : attendanceConfirmed
                          ? "You're going"
                          : "Hold circle to attend"}
                    </Text>
                  ) : null}

                  <Animated.View
                    pointerEvents={expanded ? "auto" : "none"}
                    style={[styles.detailsBlock, detailsAnimatedStyle]}
                  >
                    <ScrollView
                      nestedScrollEnabled
                      bounces
                      showsVerticalScrollIndicator={false}
                      contentContainerStyle={styles.detailsScrollContent}
                    >
                      <EventDetailsContent event={currentEvent} />
                      <EventWall event={currentEvent} />
                    </ScrollView>
                    <View pointerEvents="none" style={styles.detailsFade} />
                  </Animated.View>
                </Animated.View>
              </Animated.View>
            </PanGestureHandler>
          )}

          <NamesModal
            visible={namesModalOpen}
            title={currentEvent ? currentEvent.title : ""}
            names={currentEvent ? currentEvent.attendeesNames : []}
            participantName={participantName}
            isOwner={currentUserOwnsEvent}
            onClose={() => setNamesModalOpen(false)}
            canRemoveAttendance={attendanceConfirmed && !currentUserOwnsEvent}
            onRemoveAttendance={() => {
              removeAttendance(currentEvent);
              setNamesModalOpen(false);
            }}
            onCancelEvent={() => {
              if (currentEvent) onRemove?.(currentEvent.id);
              setNamesModalOpen(false);
            }}
          />
        </View>
      )}

      {!expanded ? (
        <>
          <TouchableOpacity
            style={styles.pulseFab}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              handleReturnToNow();
            }}
            activeOpacity={0.85}
          >
            <View style={styles.pulseFabGlyph}>
              <View style={styles.pulseFabGlyphRingOuter} />
              <View style={styles.pulseFabGlyphRingInner} />
              <View style={styles.pulseFabGlyphDot} />
            </View>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.listFab}
            onPress={goToList}
            activeOpacity={0.85}
          >
            <View style={styles.listFabGlyph}>
              {[0, 1, 2].map((row) => (
                <View key={row} style={styles.listFabGlyphRow}>
                  <View style={styles.listFabGlyphDot} />
                  <View style={styles.listFabGlyphLine} />
                </View>
              ))}
            </View>
          </TouchableOpacity>
        </>
      ) : null}

      <View style={styles.bottomActions}>
        <TouchableOpacity style={styles.button} onPress={goToCreate}>
          <Text style={styles.buttonText}>+ New Event</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function CreateEvent({
  onCreate,
  goBack,
  participantName,
}: {
  onCreate: (event: AppEvent) => void;
  goBack: () => void;
  participantName: string;
}) {
  const [title, setTitle] = useState("");
  const [time, setTime] = useState("");
  const [location, setLocation] = useState("");
  const [parsePreview, setParsePreview] = useState("");
  const [parseOk, setParseOk] = useState(true);
  const createTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Extended draft fields (revealed by the + button) ──────────────────────
  // Collapsed view mirrors an event card: title / when / where only. Tapping
  // the + button expands the card to expose every other event field.
  const [description, setDescription] = useState("");
  const [dressCode, setDressCode] = useState("");
  const [bring, setBring] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [expanded, setExpanded] = useState(false);
  const expandProgress = useSharedValue(0);

  useEffect(() => {
    expandProgress.value = withTiming(expanded ? 1 : 0, { duration: 220 });
  }, [expanded, expandProgress]);

  const animatedDetailsStyle = useAnimatedStyle(() => {
    const p = expandProgress.value;
    return {
      opacity: p,
      maxHeight: height * 0.6 * p,
      transform: [{ translateY: 12 * (1 - p) }],
      marginTop: 10 * p,
    };
  });

  // ── Share flow (mirrors EventDetailsModal) ────────────────────────────────
  // The creator *is* the host here, so the Share icon is always visible on
  // this screen. Because the event doesn't exist yet, selections made via
  // Add-hosts / Share-event are captured locally and folded into the event
  // when the user finally taps Create Event.
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<ShareAction | null>(null);
  const [shareConfirmation, setShareConfirmation] = useState<string | null>(
    null,
  );
  const [pendingCoHosts, setPendingCoHosts] = useState<string[]>([]);
  const [pendingInvitees, setPendingInvitees] = useState<string[]>([]);
  // Stable id for the draft so share links / picker keys are consistent
  // across a single CreateEvent session.
  const draftIdRef = useRef<number>(Date.now());

  // Build a preview AppEvent from the current form state so the share sheet
  // and contact picker can produce a meaningful share link + message even
  // before the user hits Create Event.
  const buildDraftEvent = (): AppEvent => {
    const ownerName = participantName?.trim() || "You";
    return ensureEventExtras({
      id: draftIdRef.current,
      title: title || "Untitled Event",
      time,
      displayTime: time,
      rawTimeInput: time,
      location: location || "TBD",
      attendeesNames: [ownerName],
      host: ownerName,
      creatorName: ownerName,
      createdByUser: true,
      coHosts: pendingCoHosts,
      description: description || "No description yet.",
      dressCode: dressCode || "TBD",
      bring: bring || "TBD",
      photoUrl,
      linkUrl,
      chatMessages: [],
    });
  };

  const handleShareConfirm = (selectedContactIds: string[]) => {
    if (selectedContactIds.length === 0) return;
    const contacts = MOCK_GENZAB_CONTACTS.filter((c) =>
      selectedContactIds.includes(c.id),
    );
    const ownerName = participantName?.trim() || "You";
    if (pickerMode === "addHosts") {
      const newCoHosts = contacts
        .map((c) => c.name)
        .filter(
          (name) =>
            !isSamePerson(name, ownerName) &&
            !pendingCoHosts.some((h) => isSamePerson(h, name)),
        );
      if (newCoHosts.length > 0) {
        setPendingCoHosts((prev) => [...prev, ...newCoHosts]);
      }
      setShareConfirmation(
        `Added ${contacts.length} host${contacts.length === 1 ? "" : "s"}.`,
      );
    } else if (pickerMode === "share") {
      const newInvitees = contacts
        .map((c) => c.name)
        .filter((name) => !pendingInvitees.some((h) => isSamePerson(h, name)));
      if (newInvitees.length > 0) {
        setPendingInvitees((prev) => [...prev, ...newInvitees]);
      }
      setShareConfirmation(
        `Invite sent to ${contacts.length} contact${contacts.length === 1 ? "" : "s"}.`,
      );
    }
    setPickerMode(null);
    setShareSheetOpen(false);
  };

  // ── Bidirectional swipe-to-return gesture ─────────────────────────────────
  // Mirrors the ListView gesture so the user gets the same ergonomics on the
  // create screen: a deliberate horizontal drag (either left or right) glides
  // the form off the corresponding edge and the parent flips `screen` back to
  // 'home', which re-mounts HomeFeed and its useState(getLandingIndex(events))
  // initializer lands on the most upcoming event card.
  //
  // activeOffsetX = activate on either direction past 15px.
  // failOffsetY  = if the user is scrolling / dragging vertically, bail so
  //                  TextInput interactions stay natural.
  const swipeBackX = useSharedValue(0);
  const [isSwipingBack, setIsSwipingBack] = useState(false);
  const SWIPE_BACK_DISTANCE_THRESHOLD = 80;
  const SWIPE_BACK_VELOCITY_THRESHOLD = 650;

  const handleSwipeBackGesture = (event: any) => {
    if (isSwipingBack) return;
    const x = event.nativeEvent.translationX;
    // Clamp to either edge so the screen can't over-drag past the viewport.
    swipeBackX.value = Math.max(-width, Math.min(x, width));
  };

  const completeSwipeBack = () => {
    goBack();
  };

  const handleSwipeBackEnd = (event: any) => {
    const { translationX, velocityX } = event.nativeEvent;
    const shouldDismiss =
      Math.abs(translationX) > SWIPE_BACK_DISTANCE_THRESHOLD ||
      Math.abs(velocityX) > SWIPE_BACK_VELOCITY_THRESHOLD;

    if (shouldDismiss) {
      setIsSwipingBack(true);
      // Glide the screen off to whichever edge the user dragged toward.
      const direction =
        translationX === 0
          ? Math.sign(velocityX) || 1
          : Math.sign(translationX);
      swipeBackX.value = withTiming(
        width * direction,
        { duration: 260 },
        (finished) => {
          if (finished) runOnJS(completeSwipeBack)();
        },
      );
    } else {
      // Didn't cross the threshold — spring back to rest.
      swipeBackX.value = withSpring(0, { damping: 20, stiffness: 220 });
    }
  };

  const animatedSwipeBackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: swipeBackX.value }],
    // Subtle fade on the way out so the screen feels like it's leaving.
    opacity: 1 - Math.min(Math.abs(swipeBackX.value) / width, 1) * 0.4,
  }));

  useEffect(() => {
    return () => {
      if (createTimerRef.current) clearTimeout(createTimerRef.current);
    };
  }, []);

  // Only parse when the user finishes typing (blur). This keeps the preview
  // from flickering / aggressively re-interpreting partial input.
  const normalizeTimeField = () => {
    if (!time.trim()) {
      setParsePreview("");
      setParseOk(true);
      return;
    }
    const parsed = parseEventDateInput(time);
    setTime(parsed.displayFormatted);
    setParsePreview(parsed.preview);
    setParseOk(parsed.dateUnderstood);
  };

  // While typing, do NOT parse. Just store the raw text and clear any
  // stale preview/warning. Parsing happens on blur or on Create.
  const handleTimeChange = (value: string) => {
    setTime(value);
    if (!value.trim()) {
      setParsePreview("");
      setParseOk(true);
      return;
    }
    if (parsePreview) {
      setParsePreview("");
      setParseOk(true);
    }
  };

  const handleCreate = () => {
    const parsed = parseEventDateInput(time);
    const ownerName = participantName?.trim() || "You";

    setTime(parsed.displayFormatted);
    setParsePreview(parsed.preview);
    setParseOk(parsed.dateUnderstood);

    if (createTimerRef.current) clearTimeout(createTimerRef.current);

    createTimerRef.current = setTimeout(() => {
      onCreate(
        ensureEventExtras({
          id: draftIdRef.current,
          title: title || "Untitled Event",
          time: parsed.formatted,
          displayTime: parsed.displayFormatted,
          rawTimeInput: time,
          location: location || "TBD",
          // Fold any contacts the user selected via the Share icon's
          // "Share event" flow directly into the attendee list so they
          // appear on the event at birth.
          attendeesNames: Array.from(new Set([ownerName, ...pendingInvitees])),
          description: description.trim() || "No description yet.",
          dressCode: dressCode.trim() || "TBD",
          bring: bring.trim() || "TBD",
          host: ownerName,
          creatorName: ownerName,
          createdByUser: true,
          // Any contacts selected via "Add hosts" before the event existed
          // get persisted as coHosts on the real event.
          coHosts: pendingCoHosts,
          photoUrl:
            photoUrl.trim() ||
            "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1200&q=80",
          linkUrl: linkUrl.trim(),
          chatMessages: [],
        }),
      );
    }, 550);
  };

  return (
    <PanGestureHandler
      onGestureEvent={handleSwipeBackGesture}
      onEnded={handleSwipeBackEnd}
      // Activate on a horizontal drag past 15px in either direction — both
      // left-swipe and right-swipe return the user to HomeFeed.
      activeOffsetX={[-15, 15]}
      // If the user's finger moves more than 20px vertically before
      // horizontally, bail out so TextInput interactions stay natural.
      failOffsetY={[-20, 20]}
    >
      <Animated.View style={[styles.createContainer, animatedSwipeBackStyle]}>
        <View style={styles.createHeaderWrap}>
          <Text style={styles.header}>New Event</Text>
        </View>

        {/* Back lives alone in the top-right. The Share icon moved down next
            to the Create Event button. */}
        <View style={styles.topRightActions}>
          <TouchableOpacity style={styles.secondaryButton} onPress={goBack}>
            <Text style={styles.secondaryButtonText}>Back</Text>
          </TouchableOpacity>
        </View>

        {shareConfirmation ? (
          <Pressable
            style={[styles.shareConfirmationBanner, styles.createShareBanner]}
            onPress={() => setShareConfirmation(null)}
          >
            <Text style={styles.shareConfirmationText}>
              {shareConfirmation}
            </Text>
            <Text style={styles.shareConfirmationDismiss}>✕</Text>
          </Pressable>
        ) : null}

        {/* Original stacked-input layout restored. Fields sit in a scroll
            view so the pinned Create-Event/Share bar at the bottom stays
            reachable even when the + button reveals all the extra fields. */}
        <ScrollView
          style={styles.createFormScroll}
          contentContainerStyle={styles.createFormScrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <TextInput
            style={styles.input}
            placeholder="What"
            placeholderTextColor="#888"
            value={title}
            onChangeText={setTitle}
          />

          <TextInput
            style={styles.input}
            placeholder="When"
            placeholderTextColor="#888"
            value={time}
            onChangeText={handleTimeChange}
            onBlur={normalizeTimeField}
            returnKeyType="done"
            onSubmitEditing={normalizeTimeField}
          />

          {parsePreview ? (
            <Text
              style={[
                styles.parsePreviewText,
                !parseOk && styles.parsePreviewTextWarning,
              ]}
            >
              {parsePreview}
            </Text>
          ) : null}

          <TextInput
            style={styles.input}
            placeholder="Where"
            placeholderTextColor="#888"
            value={location}
            onChangeText={setLocation}
          />

          {/* + / − toggle — reveals every other event field below. Uses the
              same expand-progress animation as the homefeed card. */}
          <TouchableOpacity
            style={styles.createMoreButton}
            onPress={() => setExpanded((prev) => !prev)}
            accessibilityLabel={
              expanded ? "Collapse extra fields" : "Add more details"
            }
            accessibilityRole="button"
          >
            <Text style={styles.createMoreButtonGlyph}>
              {expanded ? "−" : "+"}
            </Text>
            <Text style={styles.createMoreButtonLabel}>
              {expanded ? "Hide extra fields" : "Add more details"}
            </Text>
          </TouchableOpacity>

          <Animated.View
            pointerEvents={expanded ? "auto" : "none"}
            style={[styles.createDetailsBlock, animatedDetailsStyle]}
          >
            <TextInput
              style={[styles.input, styles.inputMultilineTall]}
              placeholder="Description"
              placeholderTextColor="#888"
              value={description}
              onChangeText={setDescription}
              multiline
              textAlignVertical="top"
            />

            <TextInput
              style={styles.input}
              placeholder="Dress code"
              placeholderTextColor="#888"
              value={dressCode}
              onChangeText={setDressCode}
            />

            <TextInput
              style={styles.input}
              placeholder="What to bring"
              placeholderTextColor="#888"
              value={bring}
              onChangeText={setBring}
            />

            <TextInput
              style={styles.input}
              placeholder="Image URL"
              placeholderTextColor="#888"
              value={photoUrl}
              onChangeText={setPhotoUrl}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <TextInput
              style={styles.input}
              placeholder="Link"
              placeholderTextColor="#888"
              value={linkUrl}
              onChangeText={setLinkUrl}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </Animated.View>
        </ScrollView>

        {/* Pinned bottom action bar — Create Event + Share button always
            stay reachable, and the hosts/invitees summary previews what
            the user has queued up before they commit. */}
        <View style={styles.createBottomBar}>
          {pendingCoHosts.length > 0 || pendingInvitees.length > 0 ? (
            <View style={styles.createSummaryWrap}>
              {pendingCoHosts.length > 0 ? (
                <View style={styles.createSummaryRow}>
                  <Text style={styles.createSummaryLabel}>
                    Hosts ({pendingCoHosts.length})
                  </Text>
                  <View style={styles.createSummaryChipsRow}>
                    {pendingCoHosts.map((name) => (
                      <View
                        key={`host-${name}`}
                        style={styles.createSummaryChip}
                      >
                        <Text style={styles.createSummaryChipText}>{name}</Text>
                        <TouchableOpacity
                          onPress={() =>
                            setPendingCoHosts((prev) =>
                              prev.filter((n) => n !== name),
                            )
                          }
                          accessibilityLabel={`Remove host ${name}`}
                        >
                          <Text style={styles.createSummaryChipRemove}>×</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
              {pendingInvitees.length > 0 ? (
                <View style={styles.createSummaryRow}>
                  <Text style={styles.createSummaryLabel}>
                    Invitees ({pendingInvitees.length})
                  </Text>
                  <View style={styles.createSummaryChipsRow}>
                    {pendingInvitees.map((name) => (
                      <View
                        key={`inv-${name}`}
                        style={styles.createSummaryChip}
                      >
                        <Text style={styles.createSummaryChipText}>{name}</Text>
                        <TouchableOpacity
                          onPress={() =>
                            setPendingInvitees((prev) =>
                              prev.filter((n) => n !== name),
                            )
                          }
                          accessibilityLabel={`Remove invitee ${name}`}
                        >
                          <Text style={styles.createSummaryChipRemove}>×</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
              <Text style={styles.createSummaryFootnote}>
                Invites are sent when you tap Create Event.
              </Text>
            </View>
          ) : null}

          <View style={styles.createActionsRow}>
            <TouchableOpacity
              style={styles.shareIconButton}
              onPress={() => setShareSheetOpen(true)}
              accessibilityLabel="Share event"
              accessibilityRole="button"
            >
              <Text style={styles.shareIconGlyph}>↗</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.createActionButton]}
              onPress={handleCreate}
            >
              <Text style={styles.buttonText}>Create Event</Text>
            </TouchableOpacity>
          </View>
        </View>

        <ShareActionSheet
          visible={shareSheetOpen && pickerMode === null}
          onClose={() => setShareSheetOpen(false)}
          onSelectAction={(action) => {
            setShareSheetOpen(false);
            setPickerMode(action);
          }}
        />

        <GenZabContactPicker
          visible={pickerMode !== null}
          mode={pickerMode ?? "share"}
          event={buildDraftEvent()}
          onClose={() => setPickerMode(null)}
          onConfirm={handleShareConfirm}
        />
      </Animated.View>
    </PanGestureHandler>
  );
}

function ListView({
  events,
  participantName,
  currentUserId,
  goBack,
  goHomeToUpcoming,
  onRemove,
  onUpdate,
  onRefresh,
}: {
  events: AppEvent[];
  participantName: string;
  currentUserId: string | null;
  goBack: () => void;
  goHomeToUpcoming: () => void;
  onRemove: (id: number) => void;
  onUpdate: (e: AppEvent) => void;
  onRefresh: () => Promise<void> | void;
}) {
  const [selectedEvent, setSelectedEvent] = useState<AppEvent | null>(null);
  const [namesModalOpen, setNamesModalOpen] = useState(false);
  const [namesEvent, setNamesEvent] = useState<AppEvent | null>(null);

  // ── Bidirectional swipe-to-return gesture ─────────────────────────────────
  // Dragging the list horizontally in either direction takes the user back to
  // the HomeFeed. Because the parent unmounts this screen and re-mounts
  // HomeFeed, HomeFeed's useState(getLandingIndex(events)) re-runs and the
  // feed lands on the most upcoming event card automatically.
  //
  // activeOffsetX = activate on either direction past 15px.
  // failOffsetY = if the drag is really vertical scrolling in the SectionList,
  // this gesture bails so the list scrolls normally.
  const swipeBackX = useSharedValue(0);
  const [isSwipingBack, setIsSwipingBack] = useState(false);
  const SWIPE_BACK_DISTANCE_THRESHOLD = 80;
  const SWIPE_BACK_VELOCITY_THRESHOLD = 650;

  const handleSwipeBackGesture = (event: any) => {
    if (isSwipingBack) return;
    const x = event.nativeEvent.translationX;
    // Clamp to either edge so the screen can't over-drag past the viewport.
    swipeBackX.value = Math.max(-width, Math.min(x, width));
  };

  const completeSwipeBack = () => {
    goHomeToUpcoming();
  };

  const handleSwipeBackEnd = (event: any) => {
    const { translationX, velocityX } = event.nativeEvent;
    const shouldDismiss =
      Math.abs(translationX) > SWIPE_BACK_DISTANCE_THRESHOLD ||
      Math.abs(velocityX) > SWIPE_BACK_VELOCITY_THRESHOLD;

    if (shouldDismiss) {
      setIsSwipingBack(true);
      // Glide the list off to whichever edge the user dragged toward.
      const direction =
        translationX === 0
          ? Math.sign(velocityX) || 1
          : Math.sign(translationX);
      swipeBackX.value = withTiming(
        width * direction,
        { duration: 260 },
        (finished) => {
          if (finished) runOnJS(completeSwipeBack)();
        },
      );
    } else {
      // Didn't cross the threshold — spring back to rest.
      swipeBackX.value = withSpring(0, { damping: 20, stiffness: 220 });
    }
  };

  const animatedSwipeBackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: swipeBackX.value }],
    // Subtle fade on the way out so the screen feels like it's leaving.
    opacity: 1 - Math.min(Math.abs(swipeBackX.value) / width, 1) * 0.4,
  }));

  const handleRemoveAttendance = async (eventToUpdate: AppEvent) => {
    if (!eventToUpdate) return;
    const updated = {
      ...eventToUpdate,
      attendeesNames: eventToUpdate.attendeesNames.filter(
        (name) => !isSamePerson(name, participantName),
      ),
    };
    onUpdate(updated);
    setSelectedEvent(updated);
    setNamesEvent(updated);
    // Persist the un-attend on the backend. No refresh — see HomeFeed
    // confirmAttendance for the rationale (refresh can wipe optimistic
    // attendance updates if the join hides the user).
    if (currentUserId && eventToUpdate.backendId) {
      try {
        await leaveEvent(eventToUpdate.backendId, currentUserId);
      } catch (err) {
        console.error("leaveEvent failed", err);
      }
    }
  };

  const handleAttendFromList = async (eventToUpdate: AppEvent) => {
    if (!eventToUpdate) return;
    const alreadyIncluded = eventToUpdate.attendeesNames.some((name) =>
      isSamePerson(name, participantName),
    );
    if (alreadyIncluded) return;
    const updated = {
      ...eventToUpdate,
      attendeesNames: uniqueAttendees([
        ...eventToUpdate.attendeesNames,
        participantName,
      ]),
    };
    onUpdate(updated);
    setSelectedEvent(updated);
    // Backend write: persist the user's RSVP. No refresh — see HomeFeed
    // confirmAttendance for the rationale.
    // joinEvent wants the original Supabase event uuid (string).
    if (currentUserId && eventToUpdate.backendId) {
      try {
        await joinEvent(eventToUpdate.backendId, currentUserId);
      } catch (err) {
        console.error("joinEvent failed", err);
      }
    }
    setNamesEvent(updated);
  };

  const sections = useMemo(() => {
    const groups: Record<string, AppEvent[]> = {};
    for (const event of events) {
      const dateKey = event.time.split(" ")[0];
      if (!groups[dateKey]) groups[dateKey] = [];
      groups[dateKey].push(event);
    }
    return Object.entries(groups).map(([title, data]) => ({ title, data }));
  }, [events]);

  const namesUserIsAttending = !!namesEvent?.attendeesNames?.some((name) =>
    isSamePerson(name, participantName),
  );
  const namesUserOwnsEvent =
    !!namesEvent?.creatorName &&
    isSamePerson(namesEvent.creatorName, participantName);

  return (
    <PanGestureHandler
      onGestureEvent={handleSwipeBackGesture}
      onEnded={handleSwipeBackEnd}
      // Activate on a horizontal drag past 15px in either direction — both
      // left-swipe and right-swipe return the user to HomeFeed.
      activeOffsetX={[-15, 15]}
      // Let the SectionList own vertical scroll. If the user's finger moves
      // more than 20px vertically before horizontally, bail out of this
      // gesture entirely.
      failOffsetY={[-20, 20]}
    >
      <Animated.View style={[styles.listContainer, animatedSwipeBackStyle]}>
        <Pressable onPress={goHomeToUpcoming} style={styles.titlePressable}>
          <Text style={styles.header}>GenZab</Text>
        </Pressable>

        <View style={styles.topRightActions}>
          <TouchableOpacity style={styles.secondaryButton} onPress={goBack}>
            <Text style={styles.secondaryButtonText}>Back</Text>
          </TouchableOpacity>
        </View>

        <SectionList
          sections={sections}
          keyExtractor={(item) => `${item.id}`}
          contentContainerStyle={styles.listContent}
          stickySectionHeadersEnabled
          showsVerticalScrollIndicator={false}
          renderSectionHeader={({ section }) => (
            <View style={styles.stickyHeaderWrap}>
              <Text style={styles.dateHeader}>{section.title}</Text>
            </View>
          )}
          renderItem={({ item, index, section }) => (
            <View
              style={
                index === 0 ? styles.dateGroupFirstRow : styles.dateGroupRow
              }
            >
              <ListEventRow
                item={item}
                participantName={participantName}
                onOpen={() => setSelectedEvent(item)}
                onOpenNames={() => {
                  setNamesEvent(item);
                  setNamesModalOpen(true);
                }}
                onAttend={handleAttendFromList}
                onLongPress={() => onRemove(item.id)}
                isLastInSection={index === section.data.length - 1}
              />
            </View>
          )}
          SectionSeparatorComponent={() => (
            <View style={styles.dateSectionGap} />
          )}
        />

        <EventDetailsModal
          event={selectedEvent}
          visible={!!selectedEvent}
          participantName={participantName}
          currentUserId={currentUserId}
          onClose={() => setSelectedEvent(null)}
          onUpdate={(updatedEvent) => {
            onUpdate(updatedEvent);
            setSelectedEvent(updatedEvent);
            if (namesEvent?.id === updatedEvent.id) {
              setNamesEvent(updatedEvent);
            }
          }}
        />

        <NamesModal
          visible={namesModalOpen}
          title={namesEvent ? namesEvent.title : ""}
          names={namesEvent ? namesEvent.attendeesNames : []}
          participantName={participantName}
          isOwner={namesUserOwnsEvent}
          onClose={() => {
            setNamesModalOpen(false);
            setNamesEvent(null);
          }}
          canRemoveAttendance={namesUserIsAttending && !namesUserOwnsEvent}
          onRemoveAttendance={() => {
            if (namesEvent) handleRemoveAttendance(namesEvent);
            setNamesModalOpen(false);
            setNamesEvent(null);
          }}
          onCancelEvent={() => {
            if (namesEvent) onRemove(namesEvent.id);
            setNamesModalOpen(false);
            setNamesEvent(null);
            setSelectedEvent(null);
          }}
        />
      </Animated.View>
    </PanGestureHandler>
  );
}

function ListEventRow({
  item,
  participantName,
  onOpen,
  onOpenNames,
  onAttend,
  onLongPress,
  isLastInSection = false,
}: {
  item: AppEvent;
  participantName: string;
  onOpen: () => void;
  onOpenNames: () => void;
  onAttend: (e: AppEvent) => void;
  onLongPress: () => void;
  isLastInSection?: boolean;
}) {
  const rowScale = useSharedValue(1);
  const rowGlow = useSharedValue(0);
  const rowFlashOpacity = useSharedValue(0);
  const userIsAttending = item.attendeesNames.some((name) =>
    isSamePerson(name, participantName),
  );

  const handleAttend = async (eventToUpdate: AppEvent) => {
    rowScale.value = withSequence(
      withTiming(1.03, { duration: 120 }),
      withTiming(0.985, { duration: 120 }),
      withTiming(1.02, { duration: 120 }),
      withTiming(1, { duration: 180 }),
    );
    rowGlow.value = withSequence(
      withTiming(0.28, { duration: 120 }),
      withTiming(0.18, { duration: 120 }),
      withTiming(0.24, { duration: 120 }),
      withTiming(0, { duration: 180 }),
    );
    if (typeof onAttend === "function") onAttend(eventToUpdate);
  };

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: rowScale.value }],
    shadowOpacity: rowGlow.value,
  }));

  const rowFlashStyle = useAnimatedStyle(() => ({
    opacity: rowFlashOpacity.value,
  }));

  const blinkRowCard = () => {
    rowFlashOpacity.value = withSequence(
      withTiming(0.85, { duration: 80 }),
      withTiming(0, { duration: 100 }),
      withTiming(0.7, { duration: 80 }),
      withTiming(0, { duration: 130 }),
    );
  };

  return (
    <Animated.View
      style={[
        styles.listItemWrap,
        isLastInSection && styles.listItemWrapLast,
        animatedStyle,
      ]}
    >
      <View style={styles.listItem}>
        <Animated.View
          pointerEvents="none"
          style={[styles.listItemFlashOverlay, rowFlashStyle]}
        />
        <TouchableOpacity
          style={styles.listItemMainPressable}
          onPress={onOpen}
          onLongPress={onLongPress}
          activeOpacity={0.85}
        >
          {userIsAttending ? (
            <View style={styles.listLine} />
          ) : (
            <View style={styles.listLineSpacer} />
          )}
          <View style={styles.listTextWrap}>
            <Text style={styles.listTitle}>{item.title}</Text>
            <Text style={styles.listMeta}>
              {(item.displayTime || item.time).includes(" at ")
                ? (item.displayTime || item.time).split(" at ")[1]
                : item.time.split(" ")[1]}{" "}
              · {item.location}
            </Text>
          </View>
        </TouchableOpacity>
        <AttendBadge
          event={item}
          participantName={participantName}
          onConfirmAttendance={handleAttend}
          onOpenNames={onOpenNames}
          onBlinkCard={blinkRowCard}
          size={LIST_ATTENDEE_SIZE}
          compact
        />
      </View>
    </Animated.View>
  );
}

// ── Share event flow ───────────────────────────────────────────────────────
// Two small dialogs used by EventDetailsModal's Share icon:
//   1. ShareActionSheet — "Add hosts" vs "Share event" bubbles
//   2. GenZabContactPicker — search + multi-select contact picker, plus an
//      optional "Share code via other method" button for share-event mode.

type ShareAction = "addHosts" | "share";

function ShareActionSheet({
  visible,
  onClose,
  onSelectAction,
}: {
  visible: boolean;
  onClose: () => void;
  onSelectAction: (action: ShareAction) => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.modalBackdrop} onPress={onClose}>
        <Pressable
          style={styles.shareSheetCard}
          onPress={(e) => e.stopPropagation?.()}
        >
          <Text style={styles.shareSheetTitle}>Share this event</Text>
          <Text style={styles.shareSheetSubtitle}>
            Pick what you want to do with this event.
          </Text>

          <View style={styles.shareBubbleRow}>
            <TouchableOpacity
              style={styles.shareBubble}
              onPress={() => onSelectAction("addHosts")}
              activeOpacity={0.85}
            >
              <View style={styles.shareBubbleIcon}>
                <Text style={styles.shareBubbleIconGlyph}>+</Text>
              </View>
              <Text style={styles.shareBubbleTitle}>Add hosts</Text>
              <Text style={styles.shareBubbleSub}>
                Let others edit this event
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.shareBubble}
              onPress={() => onSelectAction("share")}
              activeOpacity={0.85}
            >
              <View style={styles.shareBubbleIcon}>
                <Text style={styles.shareBubbleIconGlyph}>↗</Text>
              </View>
              <Text style={styles.shareBubbleTitle}>Share event</Text>
              <Text style={styles.shareBubbleSub}>Invite guests to attend</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.secondaryButtonWide}
            onPress={onClose}
          >
            <Text style={styles.secondaryButtonText}>Cancel</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function GenZabContactPicker({
  visible,
  mode,
  event,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  mode: ShareAction;
  event: AppEvent | null;
  onClose: () => void;
  onConfirm: (selectedContactIds: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Reset search + selections whenever the picker reopens so each open is
  // a fresh interaction.
  useEffect(() => {
    if (visible) {
      setQuery("");
      setSelectedIds([]);
    }
  }, [visible, mode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return MOCK_GENZAB_CONTACTS;
    return MOCK_GENZAB_CONTACTS.filter(
      (contact) =>
        contact.name.toLowerCase().includes(q) ||
        contact.handle.toLowerCase().includes(q),
    );
  }, [query]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const shareViaOtherMethod = async () => {
    if (!event) return;
    try {
      await Share.share({
        title: event.title,
        message: getEventShareMessage(event),
        url: getEventShareCode(event),
      });
    } catch {
      // The user cancelled the native share sheet — no-op.
    }
  };

  const title = mode === "addHosts" ? "Add co-hosts" : "Share event";
  const subtitle =
    mode === "addHosts"
      ? "Pick GenZab contacts to promote to host."
      : "Pick GenZab contacts to invite.";
  const confirmLabel =
    selectedIds.length === 0
      ? mode === "addHosts"
        ? "Add hosts"
        : "Send invites"
      : mode === "addHosts"
        ? `Add ${selectedIds.length} host${selectedIds.length === 1 ? "" : "s"}`
        : `Send to ${selectedIds.length} contact${selectedIds.length === 1 ? "" : "s"}`;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.modalBackdrop}>
        <View style={styles.contactPickerCard}>
          <Text style={styles.modalTitle}>{title}</Text>
          <Text style={styles.contactPickerSubtitle}>{subtitle}</Text>

          <TextInput
            style={styles.contactSearchInput}
            placeholder="Search contacts"
            placeholderTextColor="#888"
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            blurOnSubmit
          />

          <ScrollView
            style={styles.contactList}
            contentContainerStyle={styles.contactListContent}
            keyboardShouldPersistTaps="handled"
          >
            {filtered.length === 0 ? (
              <Text style={styles.contactEmpty}>No contacts match.</Text>
            ) : (
              filtered.map((contact) => {
                const isSelected = selectedIds.includes(contact.id);
                return (
                  <TouchableOpacity
                    key={contact.id}
                    style={[
                      styles.contactRow,
                      isSelected && styles.contactRowSelected,
                    ]}
                    onPress={() => toggleSelect(contact.id)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.contactAvatar}>
                      <Text style={styles.contactAvatarText}>
                        {contact.name.charAt(0).toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.contactRowTextWrap}>
                      <Text style={styles.contactName}>{contact.name}</Text>
                      <Text style={styles.contactHandle}>{contact.handle}</Text>
                    </View>
                    <View
                      style={[
                        styles.contactCheckbox,
                        isSelected && styles.contactCheckboxOn,
                      ]}
                    >
                      {isSelected ? (
                        <Text style={styles.contactCheckboxMark}>✓</Text>
                      ) : null}
                    </View>
                  </TouchableOpacity>
                );
              })
            )}
          </ScrollView>

          {mode === "share" ? (
            <TouchableOpacity
              style={styles.shareCodeButton}
              onPress={shareViaOtherMethod}
              activeOpacity={0.85}
            >
              <Text style={styles.shareCodeButtonText}>
                Share GenZab code via other method…
              </Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            style={[
              styles.button,
              selectedIds.length === 0 && styles.buttonDisabled,
            ]}
            onPress={() => {
              if (selectedIds.length === 0) return;
              onConfirm(selectedIds);
            }}
            disabled={selectedIds.length === 0}
          >
            <Text style={styles.buttonText}>{confirmLabel}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryButtonWide}
            onPress={onClose}
          >
            <Text style={styles.secondaryButtonText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

function EventDetailsModal({
  event,
  visible,
  onClose,
  participantName,
  currentUserId,
  onUpdate,
}: {
  event: AppEvent | null;
  visible: boolean;
  onClose: () => void;
  participantName: string;
  currentUserId: string | null;
  onUpdate?: (e: AppEvent) => void;
}) {
  const isOwner =
    !!event?.creatorName && isSamePerson(event.creatorName, participantName);
  // Share icon is visible to any host (creator + co-hosts), not just the
  // original creator. `isEventHost` includes the coHosts list.
  const isHost = isEventHost(event, participantName);
  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftTime, setDraftTime] = useState("");
  const [draftLocation, setDraftLocation] = useState("");
  const [draftPhotoUrl, setDraftPhotoUrl] = useState("");
  const [draftLinkUrl, setDraftLinkUrl] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftDressCode, setDraftDressCode] = useState("");
  const [draftBring, setDraftBring] = useState("");
  const [chatMessage, setChatMessage] = useState("");
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [pendingAttachment, setPendingAttachment] =
    useState<PendingAttachment | null>(null);
  // Chat messages are loaded from the backend each time the modal opens for
  // an event. We keep them in local state (rather than re-using
  // event.chatMessages) so refreshes from listAlphaEvents don't blow away the
  // chatroom — the server is the source of truth for messages now.
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Share flow — lives entirely inside this modal. `shareSheetOpen` shows the
  // Add-hosts / Share-event bubble prompt; `pickerMode` non-null opens the
  // GenZab contact picker in the matching mode.
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<ShareAction | null>(null);
  const [shareConfirmation, setShareConfirmation] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!event) return;
    const withExtras = ensureEventExtras(event);
    setIsEditing(false);
    setDraftTitle(withExtras.title || "");
    setDraftTime(withExtras.displayTime || withExtras.time || "");
    setDraftLocation(withExtras.location || "");
    setDraftPhotoUrl(withExtras.photoUrl || "");
    setDraftLinkUrl(withExtras.linkUrl || "");
    setDraftDescription(withExtras.description || "");
    setDraftDressCode(withExtras.dressCode || "");
    setDraftBring(withExtras.bring || "");
    setChatMessage("");
    setAttachmentMenuOpen(false);
    setPendingAttachment(null);
    setShareSheetOpen(false);
    setPickerMode(null);
    setShareConfirmation(null);
  }, [event]);

  // Pull chat history from the backend whenever a new event is opened. We
  // clear the local list first so messages from a previously-opened event
  // never bleed through while the new fetch is in flight. Events created
  // locally (no backendId yet) just render an empty chatroom.
  useEffect(() => {
    let cancelled = false;
    if (!event || !event.backendId) {
      setMessages([]);
      return;
    }
    setMessages([]);
    (async () => {
      try {
        const fresh = await listEventMessages(event.backendId!);
        if (cancelled) return;
        setMessages(fresh as ChatMessage[]);
      } catch (err) {
        if (cancelled) return;
        // eslint-disable-next-line no-console
        console.warn("listEventMessages failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [event?.backendId]);

  // Handlers for the share flow. `addHosts` folds the selected contacts into
  // the event's coHosts list and pushes the update back through onUpdate.
  // `share` just displays a local confirmation banner — sending invites to
  // a real backend is out of scope for this mock.
  const handleShareConfirm = (selectedContactIds: string[]) => {
    if (!event || selectedContactIds.length === 0) return;
    const contacts = MOCK_GENZAB_CONTACTS.filter((c) =>
      selectedContactIds.includes(c.id),
    );
    if (pickerMode === "addHosts") {
      const existingCoHosts = event.coHosts || [];
      const newCoHosts = contacts
        .map((c) => c.name)
        .filter(
          (name) =>
            !isSamePerson(name, event.creatorName || "") &&
            !existingCoHosts.some((h) => isSamePerson(h, name)),
        );
      if (newCoHosts.length > 0) {
        onUpdate?.(
          ensureEventExtras({
            ...event,
            coHosts: [...existingCoHosts, ...newCoHosts],
          }),
        );
      }
      setShareConfirmation(
        `Added ${contacts.length} host${contacts.length === 1 ? "" : "s"}.`,
      );
    } else if (pickerMode === "share") {
      setShareConfirmation(
        `Invite sent to ${contacts.length} contact${contacts.length === 1 ? "" : "s"}.`,
      );
    }
    setPickerMode(null);
    setShareSheetOpen(false);
  };

  const handleSave = async () => {
    if (!event) return;
    const parsed = parseEventDateInput(draftTime);
    const updatedLocal = ensureEventExtras({
      ...event,
      title: draftTitle.trim() || "Untitled Event",
      time: parsed.formatted,
      displayTime: parsed.displayFormatted,
      location: draftLocation.trim() || "TBD",
      photoUrl: draftPhotoUrl.trim(),
      linkUrl: draftLinkUrl.trim(),
      description: draftDescription.trim() || "No description yet.",
      dressCode: draftDressCode.trim() || "TBD",
      bring: draftBring.trim() || "TBD",
    });
    // Optimistic local update so the form snaps closed immediately.
    onUpdate?.(updatedLocal);
    setDraftTime(parsed.displayFormatted);
    setIsEditing(false);

    // Persist to Supabase. Without a backendId this is a local-only event
    // (e.g. just-created and not yet round-tripped) — leave the local update
    // in place and skip the backend write.
    if (!event.backendId) return;
    try {
      await updateAlphaEvent(event.backendId, {
        title: updatedLocal.title,
        time: updatedLocal.time,
        location: updatedLocal.location,
        description: updatedLocal.description,
        dress_code: updatedLocal.dressCode,
        bring: updatedLocal.bring,
        photo_url: updatedLocal.photoUrl,
        link_url: updatedLocal.linkUrl,
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("updateAlphaEvent failed:", err);
    }
  };

  const pickAttachmentSource = (source: AttachmentSource) => {
    const labels: Record<AttachmentSource, string> = {
      photo: "Photo from library",
      gdrive: "File from Google Drive",
      onedrive: "File from OneDrive",
    };
    setPendingAttachment({ source, label: labels[source] });
    setAttachmentMenuOpen(false);
  };

  const postChatMessage = async () => {
    console.log("SEND PRESSED");
    if (!event) {
      console.log("NO SELECTED EVENT");
      return;
    }
    if (!currentUserId) {
      console.log("NO CURRENT USER");
      return;
    }
    if (!chatMessage.trim()) {
      console.log("EMPTY MESSAGE");
      return;
    }
    console.log("SENDING MESSAGE:", {
      eventId: event.backendId,
      userId: currentUserId,
      text: chatMessage.trim(),
    });

    // Optimistic insert so the bubble appears immediately. We'll replace the
    // whole list with the freshly-fetched server view once the write lands.
    const optimistic: ChatMessage = {
      id: Date.now(),
      author: participantName || "You",
      text: chatMessage.trim(),
      photoUrl:
        pendingAttachment?.source === "photo" ? pendingAttachment.label : "",
      fileUrl:
        pendingAttachment && pendingAttachment.source !== "photo"
          ? pendingAttachment.label
          : "",
      createdAt: formatDisplayDateTime(new Date()),
    };
    setMessages((prev) => [...prev, optimistic]);
    const textToSend = chatMessage.trim();
    setChatMessage("");
    setPendingAttachment(null);

    // Persist + re-fetch. Without a backendId this is a local-only event
    // (e.g. just-created and not yet round-tripped) — skip the backend write
    // and keep the optimistic bubble in place.
    if (!event.backendId) return;
    try {
      await sendEventMessage(event.backendId, currentUserId, textToSend);
      console.log("MESSAGE SENT");
      const fresh = await listEventMessages(event.backendId);
      console.log("MESSAGES AFTER SEND:", fresh);
      setMessages(fresh as ChatMessage[]);
    } catch (err) {
      console.error("sendEventMessage failed", err);
    }
  };

  // When the user has typed something, the right-hand button in the chat
  // input bar morphs from "+" (open attachment menu) into a send arrow
  // that posts the message. Pending attachments also flip the button to
  // send mode so the user can commit an attachment with no text.
  const hasDraftMessage = chatMessage.trim().length > 0 || !!pendingAttachment;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        // iOS lifts the whole card so the pinned input bar rides up with
        // the keyboard. Android already resizes the window.
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.modalCard}>
          <View style={styles.modalHeaderRow}>
            <Text style={styles.modalTitle}>{event ? event.title : ""}</Text>
            <View style={styles.modalHeaderActions}>
              {isHost ? (
                <TouchableOpacity
                  style={styles.shareIconButton}
                  onPress={() => setShareSheetOpen(true)}
                  accessibilityLabel="Share event"
                  accessibilityRole="button"
                >
                  <Text style={styles.shareIconGlyph}>↗</Text>
                </TouchableOpacity>
              ) : null}
              {isOwner ? (
                <TouchableOpacity
                  style={styles.inlineActionButton}
                  onPress={() =>
                    isEditing ? handleSave() : setIsEditing(true)
                  }
                >
                  <Text style={styles.inlineActionButtonText}>
                    {isEditing ? "Save" : "Edit"}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>

          {shareConfirmation ? (
            <Pressable
              style={styles.shareConfirmationBanner}
              onPress={() => setShareConfirmation(null)}
            >
              <Text style={styles.shareConfirmationText}>
                {shareConfirmation}
              </Text>
              <Text style={styles.shareConfirmationDismiss}>✕</Text>
            </Pressable>
          ) : null}

          {event && (
            <ScrollView
              style={styles.modalBodyScroll}
              contentContainerStyle={styles.modalBodyScrollContent}
              showsVerticalScrollIndicator={false}
              bounces
            >
              {isEditing ? (
                <View style={styles.editFormWrap}>
                  <Text style={styles.detailLabel}>Title</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftTitle}
                    onChangeText={setDraftTitle}
                    placeholder="Title"
                    placeholderTextColor="#888"
                  />
                  <Text style={styles.detailLabel}>Date and time</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftTime}
                    onChangeText={setDraftTime}
                    onBlur={() =>
                      setDraftTime(
                        parseEventDateInput(draftTime).displayFormatted,
                      )
                    }
                    placeholder="Saturday April 18, 2026 at 18:00"
                    placeholderTextColor="#888"
                  />
                  <Text style={styles.detailLabel}>Place</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftLocation}
                    onChangeText={setDraftLocation}
                    placeholder="Place"
                    placeholderTextColor="#888"
                  />
                  <Text style={styles.detailLabel}>Image</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftPhotoUrl}
                    onChangeText={setDraftPhotoUrl}
                    placeholder="Image URL"
                    placeholderTextColor="#888"
                    autoCapitalize="none"
                  />
                  <Text style={styles.detailLabel}>Venue link</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftLinkUrl}
                    onChangeText={setDraftLinkUrl}
                    placeholder="Venue link"
                    placeholderTextColor="#888"
                    autoCapitalize="none"
                  />
                  <Text style={styles.detailLabel}>Description</Text>
                  <TextInput
                    style={[styles.inputAlt, styles.inputMultiline]}
                    value={draftDescription}
                    onChangeText={setDraftDescription}
                    placeholder="Description"
                    placeholderTextColor="#888"
                    multiline
                  />
                  <Text style={styles.detailLabel}>Dress code</Text>
                  <TextInput
                    style={styles.inputAlt}
                    value={draftDressCode}
                    onChangeText={setDraftDressCode}
                    placeholder="Dress code"
                    placeholderTextColor="#888"
                  />
                  <Text style={styles.detailLabel}>What to bring</Text>
                  <TextInput
                    style={[styles.inputAlt, styles.inputMultiline]}
                    value={draftBring}
                    onChangeText={setDraftBring}
                    placeholder="What to bring"
                    placeholderTextColor="#888"
                    multiline
                  />
                </View>
              ) : (
                <>
                  <Text style={styles.modalMeta}>
                    {event ? event.displayTime || event.time : ""}
                  </Text>
                  <Text style={styles.modalMeta}>
                    {event ? event.location : ""}
                  </Text>
                  <EventDetailsContent event={event} />
                </>
              )}

              {event ? (
                <View style={styles.chatroomWrap}>
                  <Text style={styles.chatroomTitle}>Chatroom</Text>
                  {messages.length ? (
                    messages.map((message) => (
                      <View key={message.id} style={styles.chatBubble}>
                        <Text style={styles.chatAuthor}>{message.author}</Text>
                        {message.text ? (
                          <Text style={styles.chatText}>{message.text}</Text>
                        ) : null}
                        {message.photoUrl ? (
                          <Text style={styles.chatAttachment}>
                            📷 {message.photoUrl}
                          </Text>
                        ) : null}
                        {message.fileUrl ? (
                          <Text style={styles.chatAttachment}>
                            📎 {message.fileUrl}
                          </Text>
                        ) : null}
                        <Text style={styles.chatTimestamp}>
                          {message.createdAt}
                        </Text>
                      </View>
                    ))
                  ) : (
                    <Text style={styles.chatroomEmpty}>No messages yet.</Text>
                  )}
                </View>
              ) : null}
            </ScrollView>
          )}

          {/* Fixed chat input bar — pinned to the bottom of the modal card.
              Rides up with the keyboard via KeyboardAvoidingView and drops
              back down when the keyboard is dismissed. Hidden while the
              user is in the edit form so the Save button isn't obscured. */}
          {event && !isEditing ? (
            <View style={styles.chatInputBarWrap}>
              {pendingAttachment ? (
                <View style={styles.attachmentChip}>
                  <Text style={styles.attachmentChipText}>
                    {pendingAttachment.label}
                  </Text>
                  <TouchableOpacity
                    onPress={() => setPendingAttachment(null)}
                    style={styles.attachmentChipRemove}
                    accessibilityLabel="Remove attachment"
                  >
                    <Text style={styles.attachmentChipRemoveText}>×</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              <View style={styles.chatInputBar}>
                <TextInput
                  style={styles.chatInputBarField}
                  value={chatMessage}
                  onChangeText={setChatMessage}
                  placeholder="Message the group"
                  placeholderTextColor="#888"
                  multiline
                  returnKeyType="default"
                />
                <TouchableOpacity
                  style={[
                    styles.chatActionButton,
                    hasDraftMessage && styles.chatActionButtonSend,
                  ]}
                  onPress={
                    hasDraftMessage
                      ? postChatMessage
                      : () => setAttachmentMenuOpen(true)
                  }
                  accessibilityLabel={
                    hasDraftMessage ? "Send message" : "Attach a file"
                  }
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.chatActionButtonGlyph,
                      hasDraftMessage && styles.chatActionButtonGlyphSend,
                    ]}
                  >
                    {hasDraftMessage ? "↑" : "+"}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          {isEditing ? (
            <TouchableOpacity style={styles.button} onPress={handleSave}>
              <Text style={styles.buttonText}>Save changes</Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity style={styles.button} onPress={onClose}>
            <Text style={styles.buttonText}>Close</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      <ShareActionSheet
        visible={shareSheetOpen && pickerMode === null}
        onClose={() => setShareSheetOpen(false)}
        onSelectAction={(action) => {
          setShareSheetOpen(false);
          setPickerMode(action);
        }}
      />

      <GenZabContactPicker
        visible={pickerMode !== null}
        mode={pickerMode ?? "share"}
        event={event}
        onClose={() => setPickerMode(null)}
        onConfirm={handleShareConfirm}
      />

      <Modal
        visible={attachmentMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAttachmentMenuOpen(false)}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => setAttachmentMenuOpen(false)}
        >
          <Pressable
            style={styles.attachmentMenuCard}
            onPress={(e) => e.stopPropagation?.()}
          >
            <Text style={styles.attachmentMenuTitle}>Attach a file</Text>
            <Text style={styles.attachmentMenuSubtitle}>
              Choose where you want to share from.
            </Text>
            <TouchableOpacity
              style={styles.attachmentMenuRow}
              onPress={() => pickAttachmentSource("photo")}
            >
              <View
                style={[
                  styles.attachmentMenuIcon,
                  { backgroundColor: "#1f3a2a" },
                ]}
              >
                <Text style={styles.attachmentMenuIconText}>🖼️</Text>
              </View>
              <View style={styles.attachmentMenuRowTextWrap}>
                <Text style={styles.attachmentMenuRowTitle}>Photo library</Text>
                <Text style={styles.attachmentMenuRowSub}>
                  Pictures and videos on your device
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.attachmentMenuRow}
              onPress={() => pickAttachmentSource("gdrive")}
            >
              <View
                style={[
                  styles.attachmentMenuIcon,
                  { backgroundColor: "#1e2b4a" },
                ]}
              >
                <Text style={styles.attachmentMenuIconText}>📁</Text>
              </View>
              <View style={styles.attachmentMenuRowTextWrap}>
                <Text style={styles.attachmentMenuRowTitle}>Google Drive</Text>
                <Text style={styles.attachmentMenuRowSub}>
                  Documents and files from Drive
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.attachmentMenuRow}
              onPress={() => pickAttachmentSource("onedrive")}
            >
              <View
                style={[
                  styles.attachmentMenuIcon,
                  { backgroundColor: "#1e2c38" },
                ]}
              >
                <Text style={styles.attachmentMenuIconText}>☁️</Text>
              </View>
              <View style={styles.attachmentMenuRowTextWrap}>
                <Text style={styles.attachmentMenuRowTitle}>OneDrive</Text>
                <Text style={styles.attachmentMenuRowSub}>
                  Documents and files from OneDrive
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.attachmentMenuCancel}
              onPress={() => setAttachmentMenuOpen(false)}
            >
              <Text style={styles.attachmentMenuCancelText}>Cancel</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>
    </Modal>
  );
}

function NamesModal({
  visible,
  title,
  names,
  participantName,
  onClose,
  onRemoveAttendance,
  canRemoveAttendance,
  isOwner = false,
  onCancelEvent,
}: {
  visible: boolean;
  title: string;
  names: string[];
  participantName: string;
  onClose: () => void;
  onRemoveAttendance?: () => void;
  canRemoveAttendance?: boolean;
  isOwner?: boolean;
  onCancelEvent?: () => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Going to {title}</Text>
          <ScrollView style={styles.namesList}>
            {names.map((name, idx) => {
              const isCurrentUser = isSamePerson(name, participantName);
              return (
                <Text key={`${name}-${idx}`} style={styles.nameRow}>
                  {isCurrentUser ? `${name} (You)` : name}
                </Text>
              );
            })}
          </ScrollView>

          {isOwner ? (
            <TouchableOpacity
              style={styles.decommitButton}
              onPress={onCancelEvent}
            >
              <Text style={styles.decommitButtonText}>Cancel event</Text>
            </TouchableOpacity>
          ) : canRemoveAttendance ? (
            <TouchableOpacity
              style={styles.decommitButton}
              onPress={onRemoveAttendance}
            >
              <Text style={styles.decommitButtonText}>Not going anymore</Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity style={styles.button} onPress={onClose}>
            <Text style={styles.buttonText}>Close</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#121212",
    alignItems: "center",
    justifyContent: "center",
  },
  // New Event screen has its own layout so the title can sit higher.
  createContainer: {
    flex: 1,
    backgroundColor: "#121212",
    alignItems: "center",
    justifyContent: "flex-start",
  },
  createHeaderWrap: {
    marginTop: 70,
    marginBottom: 20,
    alignItems: "center",
  },
  createFormWrap: {
    width: "100%",
    alignItems: "center",
    flex: 1,
    justifyContent: "flex-start",
    paddingTop: 8,
  },
  createFormScroll: {
    width: "100%",
    flex: 1,
  },
  createFormScrollContent: {
    alignItems: "center",
    paddingTop: 8,
    // Leave room at the bottom so the last field isn't hidden under the
    // pinned bottom bar.
    paddingBottom: 220,
  },
  createDetailsBlock: {
    width: "100%",
    alignItems: "center",
    overflow: "hidden",
  },
  inputMultilineTall: {
    minHeight: 110,
    textAlignVertical: "top",
  },
  createMoreButton: {
    marginTop: 2,
    marginBottom: 14,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 999,
    backgroundColor: "#1E1E1E",
    borderWidth: 1,
    borderColor: "#2a2a2a",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  createMoreButtonGlyph: {
    color: "#93c5fd",
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 20,
  },
  createMoreButtonLabel: {
    color: "#93c5fd",
    fontSize: 14,
    fontWeight: "600",
  },
  // Bottom action bar is pinned to the bottom of the screen so both the
  // Create Event button and the Share icon stay reachable regardless of
  // how much content is above them.
  createBottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 24,
    alignItems: "center",
    paddingHorizontal: 20,
  },
  createSummaryWrap: {
    width: "92%",
    backgroundColor: "#1E1E1E",
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 10,
  },
  createSummaryRow: {
    marginBottom: 6,
  },
  createSummaryLabel: {
    color: "#93c5fd",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
    letterSpacing: 0.3,
  },
  createSummaryChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  createSummaryChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#2a2a2a",
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    gap: 6,
  },
  createSummaryChipText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "600",
  },
  createSummaryChipRemove: {
    color: "#888",
    fontSize: 14,
    fontWeight: "700",
  },
  createSummaryFootnote: {
    color: "#888",
    fontSize: 11,
    marginTop: 4,
    fontStyle: "italic",
  },
  createActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  createActionButton: {
    marginTop: 0,
  },
  listContainer: {
    flex: 1,
    backgroundColor: "#121212",
    paddingTop: 118,
  },
  detailContentWrap: {
    width: "100%",
  },
  listContent: {
    paddingHorizontal: 20,
    paddingBottom: 120,
  },
  dateSectionGap: {
    height: 16,
  },
  dateGroupFirstRow: {
    marginTop: 10,
  },
  dateGroupRow: {
    marginTop: 12,
  },
  titlePressable: {
    position: "absolute",
    top: 60,
    alignSelf: "center",
    zIndex: 50,
  },
  progressTextWrap: {
    position: "absolute",
    top: 102,
    alignSelf: "center",
    zIndex: 40,
  },
  progressText: {
    color: "#a3a3a3",
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  header: {
    fontSize: 28,
    fontWeight: "bold",
    color: "white",
  },
  headerPressed: {
    opacity: 0.55,
  },
  entryTitle: {
    fontSize: 30,
    fontWeight: "700",
    color: "#fff",
    marginBottom: 10,
    textAlign: "center",
    width: "82%",
  },
  entrySubtitle: {
    fontSize: 17,
    color: "#bbb",
    marginBottom: 28,
    textAlign: "center",
    width: "78%",
    lineHeight: 24,
  },
  loadingText: {
    color: "#fff",
    marginTop: 18,
    fontSize: 18,
    fontWeight: "600",
  },
  topRightActions: {
    position: "absolute",
    top: 58,
    right: 20,
    zIndex: 20,
  },
  topRightActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  createShareBanner: {
    position: "absolute",
    top: 110,
    left: 20,
    right: 20,
    zIndex: 15,
  },
  listFab: {
    position: "absolute",
    right: 24,
    // Nudged down 4px from the New Event pill's bottom (30) so the FAB's
    // vertical center aligns with the New Event button's center (the Pulse
    // FAB sits directly above it). The whole stack was lowered 20px from
    // its original position to keep the Pulse FAB off the event card.
    bottom: 26,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#4CAF50",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 30,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 8,
  },
  listFabGlyph: {
    width: 24,
    gap: 5,
  },
  listFabGlyphRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  listFabGlyphDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#fff",
    marginRight: 5,
  },
  listFabGlyphLine: {
    flex: 1,
    height: 2,
    borderRadius: 2,
    backgroundColor: "#fff",
  },
  // Pulse FAB — stacked directly above the list-view FAB. Same 58x58 /
  // #4CAF50 colour theme as New Event + List view; 12px gap between the
  // two FABs (26 bottom + 58 height + 12 gap = 96). Lowered 20px with the
  // rest of the FAB stack so the ring glyph no longer clips into the
  // event card above.
  pulseFab: {
    position: "absolute",
    right: 24,
    bottom: 96,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#4CAF50",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 30,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 8,
  },
  pulseFabGlyph: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  pulseFabGlyphRingOuter: {
    position: "absolute",
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.55)",
  },
  pulseFabGlyphRingInner: {
    position: "absolute",
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.85)",
  },
  pulseFabGlyphDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#fff",
  },
  secondaryButton: {
    backgroundColor: "#1E1E1E",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  secondaryButtonWide: {
    backgroundColor: "#1E1E1E",
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 20,
    alignSelf: "stretch",
    alignItems: "center",
    marginTop: 8,
  },
  secondaryButtonText: {
    color: "#fff",
    fontWeight: "600",
  },
  deckStack: {
    alignItems: "center",
    width: "100%",
  },
  cardWrap: {
    zIndex: 2,
    marginTop: 24,
  },
  card: {
    width: width * 0.85,
    minHeight: 400,
    backgroundColor: "#1E1E1E",
    borderRadius: 20,
    padding: 22,
    justifyContent: "center",
    overflow: "hidden",
  },
  activeCard: {
    zIndex: 2,
    backgroundColor: "#1E1E1E",
    opacity: 1,
    justifyContent: "flex-start",
    position: "relative",
  },
  previewCard: {
    position: "absolute",
    top: "50%",
    marginTop: -190,
    zIndex: 1,
    justifyContent: "center",
  },
  prevOverlayCard: {
    position: "absolute",
    top: "50%",
    marginTop: -190,
    zIndex: 3,
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 12,
  },
  cardPreviewContent: {
    flex: 1,
    justifyContent: "center",
    alignSelf: "stretch",
    paddingBottom: 0,
    paddingRight: 84,
  },
  cardMainContent: {
    alignSelf: "stretch",
    paddingBottom: 18,
    paddingRight: 84,
  },
  cardMainContentCentered: {
    flex: 1,
    justifyContent: "center",
  },
  cardContentTapAreaCollapsed: {
    flex: 1,
    alignSelf: "stretch",
  },
  cardContentTapAreaExpanded: {
    alignSelf: "stretch",
  },
  cardBottomRight: {
    position: "absolute",
    right: 22,
    bottom: 22,
    zIndex: 4,
  },
  attendeeBadgeWrap: {
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    backgroundColor: "#171717",
  },
  attendeeBadgeWrapCompact: {
    backgroundColor: "#141414",
    marginLeft: 12,
    flexShrink: 0,
  },
  attendeeGlow: {
    position: "absolute",
    backgroundColor: "#22c55e",
    opacity: 0,
  },
  attendeeOutline: {
    position: "absolute",
    borderColor: "rgba(147, 197, 253, 0.25)",
    borderWidth: 2,
  },
  attendeeBadgeContent: {
    alignItems: "center",
    justifyContent: "center",
  },
  attendeeCountNumber: {
    fontSize: 18,
    fontWeight: "700",
    color: "#93c5fd",
  },
  attendeeCountNumberCompact: {
    fontSize: 15,
  },
  holdBadgeHintWrap: {
    position: "absolute",
    bottom: -16,
  },
  holdBadgeHint: {
    color: "#727272",
    fontSize: 10,
    fontWeight: "700",
  },
  title: {
    fontSize: 24,
    fontWeight: "bold",
    color: "white",
    marginBottom: 10,
  },
  text: {
    fontSize: 18,
    color: "#ccc",
    marginBottom: 5,
  },
  holdHint: {
    position: "absolute",
    left: 22,
    right: 100,
    bottom: 44,
    color: "#7d7d7d",
    fontSize: 12,
  },
  cardFlashOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(34,197,94,0.36)",
    borderRadius: 20,
    zIndex: 3,
  },
  detailsBlock: {
    overflow: "hidden",
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
    paddingTop: 14,
    flexShrink: 1,
  },
  detailsScrollContent: {
    paddingBottom: 94,
  },
  detailsFade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 42,
    backgroundColor: "rgba(30,30,30,0.92)",
  },
  detailLabel: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "700",
    marginTop: 6,
  },
  detailText: {
    color: "#bbb",
    fontSize: 15,
    lineHeight: 22,
  },
  mediaBlock: {
    marginTop: 6,
    marginBottom: 10,
  },
  eventImage: {
    width: "100%",
    height: 170,
    borderRadius: 14,
    marginBottom: 10,
    backgroundColor: "#2a2a2a",
  },
  linkButton: {
    alignSelf: "flex-start",
    backgroundColor: "#1b2636",
    borderWidth: 1,
    borderColor: "#2f4f75",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
  },
  linkButtonText: {
    color: "#93c5fd",
    fontWeight: "700",
    fontSize: 14,
  },
  bottomActions: {
    position: "absolute",
    // Whole FAB stack (New Event / List / Pulse) lowered 20px so the Pulse
    // FAB sits below the event card without overlap.
    bottom: 30,
    alignItems: "center",
  },
  button: {
    backgroundColor: "#4CAF50",
    paddingVertical: 15,
    paddingHorizontal: 24,
    borderRadius: 30,
    alignSelf: "center",
    marginTop: 12,
  },
  buttonText: {
    color: "white",
    fontWeight: "bold",
  },
  parsePreviewText: {
    width: "80%",
    color: "#8fd6a7",
    fontSize: 12,
    marginTop: -8,
    marginBottom: 12,
  },
  parsePreviewTextWarning: {
    color: "#f5c16c",
  },
  input: {
    width: "80%",
    backgroundColor: "#1E1E1E",
    color: "white",
    padding: 15,
    borderRadius: 10,
    marginBottom: 15,
  },
  inputAlt: {
    backgroundColor: "#2a2a2a",
    color: "white",
    padding: 12,
    borderRadius: 10,
    marginBottom: 10,
    fontSize: 14,
  },
  inputMultiline: {
    minHeight: 72,
    textAlignVertical: "top",
  },
  emptyWrap: {
    alignItems: "center",
  },
  emptyTitle: {
    color: "#fff",
    fontSize: 22,
    fontWeight: "700",
    marginBottom: 8,
  },
  emptyText: {
    color: "#aaa",
    fontSize: 15,
  },
  stickyHeaderWrap: {
    backgroundColor: "#121212",
    paddingBottom: 10,
    paddingTop: 6,
  },
  dateHeader: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "700",
  },
  listItemWrap: {
    shadowColor: "#86efac",
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
  },
  listItemWrapLast: {
    marginBottom: 4,
  },
  listItem: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1E1E1E",
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    position: "relative",
    overflow: "hidden",
  },
  listItemFlashOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(34,197,94,0.3)",
    borderRadius: 16,
  },
  listItemMainPressable: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  listLine: {
    width: 4,
    height: 42,
    backgroundColor: "#4CAF50",
    borderRadius: 4,
    marginRight: 12,
  },
  listLineSpacer: {
    width: 4,
    height: 42,
    marginRight: 12,
  },
  listTextWrap: {
    flex: 1,
  },
  listTitle: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 4,
  },
  listMeta: {
    color: "#aaa",
    fontSize: 14,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 360,
    maxHeight: "84%",
    backgroundColor: "#1E1E1E",
    borderRadius: 20,
    padding: 20,
  },
  modalHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  modalTitle: {
    color: "#fff",
    fontSize: 20,
    fontWeight: "700",
    flex: 1,
    marginRight: 10,
  },
  modalMeta: {
    color: "#bbb",
    fontSize: 15,
    marginBottom: 6,
  },
  modalBodyScroll: {
    marginTop: 6,
    marginBottom: 4,
    maxHeight: height * 0.5,
  },
  modalBodyScrollContent: {
    paddingBottom: 10,
  },
  inlineActionButton: {
    backgroundColor: "#2a2a2a",
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  inlineActionButtonText: {
    color: "#93c5fd",
    fontWeight: "700",
    fontSize: 13,
  },
  editFormWrap: {
    paddingBottom: 10,
  },
  namesList: {
    marginTop: 16,
    marginBottom: 18,
  },
  nameRow: {
    color: "#fff",
    fontSize: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#2a2a2a",
  },
  decommitButton: {
    marginTop: 16,
    alignSelf: "flex-start",
    backgroundColor: "#2A1A1A",
    borderWidth: 1,
    borderColor: "#7f1d1d",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
  },
  decommitButtonText: {
    color: "#fca5a5",
    fontWeight: "700",
    fontSize: 14,
  },
  // ── Event wall (read-only feed inside the inline detail view) ────────────
  eventWallWrap: {
    marginTop: 22,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
  },
  eventWallTitle: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 10,
  },
  eventWallEmpty: {
    color: "#555",
    fontSize: 14,
    fontStyle: "italic",
  },
  eventWallPost: {
    backgroundColor: "#242424",
    borderLeftWidth: 3,
    borderLeftColor: "#4CAF50",
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  eventWallAuthor: {
    color: "#93c5fd",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 3,
  },
  eventWallText: {
    color: "#e5e5e5",
    fontSize: 14,
    lineHeight: 20,
  },
  eventWallAttachment: {
    color: "#cfd8dc",
    fontSize: 13,
    marginTop: 6,
  },
  eventWallTimestamp: {
    color: "#666",
    fontSize: 11,
    marginTop: 6,
  },
  chatroomWrap: {
    marginTop: 24,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
  },
  chatroomTitle: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 4,
  },
  chatroomSubtitle: {
    color: "#666",
    fontSize: 12,
    marginBottom: 14,
    lineHeight: 18,
  },
  chatroomEmpty: {
    color: "#555",
    fontSize: 14,
    marginBottom: 14,
    fontStyle: "italic",
  },
  chatBubble: {
    backgroundColor: "#2a2a2a",
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  chatAuthor: {
    color: "#93c5fd",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 4,
  },
  chatText: {
    color: "#e5e5e5",
    fontSize: 14,
    lineHeight: 20,
  },
  chatAttachment: {
    color: "#888",
    fontSize: 12,
    marginTop: 4,
  },
  chatTimestamp: {
    color: "#555",
    fontSize: 11,
    marginTop: 6,
  },
  chatInputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  chatInputBox: {
    flex: 1,
    marginBottom: 0,
  },
  attachmentButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#2a2a2a",
    borderWidth: 1,
    borderColor: "#3a3a3a",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  attachmentButtonIcon: {
    color: "#93c5fd",
    fontSize: 26,
    fontWeight: "700",
    lineHeight: 28,
    marginTop: -2,
  },
  attachmentChip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#1f2b3a",
    borderWidth: 1,
    borderColor: "#2f4f75",
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 8,
  },
  attachmentChipText: {
    color: "#93c5fd",
    fontSize: 13,
    fontWeight: "600",
    marginRight: 6,
  },
  attachmentChipRemove: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  attachmentChipRemoveText: {
    color: "#93c5fd",
    fontSize: 16,
    lineHeight: 18,
    fontWeight: "700",
  },
  chatInputBarWrap: {
    paddingHorizontal: 4,
    paddingTop: 8,
    paddingBottom: 4,
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
  },
  chatInputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  chatInputBarField: {
    flex: 1,
    backgroundColor: "#2a2a2a",
    color: "#fff",
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 14,
    fontSize: 14,
    maxHeight: 120,
  },
  chatActionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#2a2a2a",
    alignItems: "center",
    justifyContent: "center",
  },
  chatActionButtonSend: {
    backgroundColor: "#3b82f6",
  },
  chatActionButtonGlyph: {
    color: "#93c5fd",
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 24,
  },
  chatActionButtonGlyphSend: {
    color: "#fff",
  },
  attachmentMenuCard: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#1E1E1E",
    borderRadius: 20,
    padding: 18,
  },
  attachmentMenuTitle: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 4,
  },
  attachmentMenuSubtitle: {
    color: "#888",
    fontSize: 13,
    marginBottom: 14,
  },
  attachmentMenuRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderRadius: 12,
  },
  attachmentMenuIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  attachmentMenuIconText: {
    fontSize: 20,
  },
  attachmentMenuRowTextWrap: {
    flex: 1,
  },
  attachmentMenuRowTitle: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  attachmentMenuRowSub: {
    color: "#888",
    fontSize: 12,
    marginTop: 2,
  },
  attachmentMenuCancel: {
    marginTop: 10,
    paddingVertical: 12,
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
  },
  attachmentMenuCancelText: {
    color: "#93c5fd",
    fontSize: 14,
    fontWeight: "600",
  },

  // Share-event flow styles ─────────────────────────────────────────────
  modalHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  shareIconButton: {
    backgroundColor: "#2a2a2a",
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  shareIconGlyph: {
    color: "#93c5fd",
    fontSize: 16,
    fontWeight: "700",
  },
  shareConfirmationBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#1f3a2a",
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 8,
    marginBottom: 2,
  },
  shareConfirmationText: {
    color: "#a7f3d0",
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
    marginRight: 8,
  },
  shareConfirmationDismiss: {
    color: "#a7f3d0",
    fontSize: 14,
    fontWeight: "700",
  },
  shareSheetCard: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: "#1E1E1E",
    borderRadius: 20,
    padding: 20,
  },
  shareSheetTitle: {
    color: "#fff",
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 4,
  },
  shareSheetSubtitle: {
    color: "#bbb",
    fontSize: 14,
    marginBottom: 16,
  },
  shareBubbleRow: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 6,
  },
  shareBubble: {
    flex: 1,
    backgroundColor: "#2a2a2a",
    borderRadius: 18,
    paddingVertical: 18,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  shareBubbleIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#1E1E1E",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  shareBubbleIconGlyph: {
    color: "#93c5fd",
    fontSize: 22,
    fontWeight: "700",
  },
  shareBubbleTitle: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 2,
  },
  shareBubbleSub: {
    color: "#888",
    fontSize: 12,
    textAlign: "center",
  },
  contactPickerCard: {
    width: "100%",
    maxWidth: 360,
    maxHeight: "84%",
    backgroundColor: "#1E1E1E",
    borderRadius: 20,
    padding: 20,
  },
  contactPickerSubtitle: {
    color: "#bbb",
    fontSize: 13,
    marginTop: 4,
    marginBottom: 10,
  },
  contactSearchInput: {
    backgroundColor: "#2a2a2a",
    color: "#fff",
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
    fontSize: 14,
    marginBottom: 10,
  },
  contactList: {
    maxHeight: height * 0.4,
    marginBottom: 6,
  },
  contactListContent: {
    paddingBottom: 4,
  },
  contactRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 14,
    marginBottom: 4,
  },
  contactRowSelected: {
    backgroundColor: "#1f2a3a",
  },
  contactAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#2a2a2a",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  contactAvatarText: {
    color: "#93c5fd",
    fontSize: 15,
    fontWeight: "700",
  },
  contactRowTextWrap: {
    flex: 1,
  },
  contactName: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  contactHandle: {
    color: "#888",
    fontSize: 12,
    marginTop: 1,
  },
  contactCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: "#555",
    alignItems: "center",
    justifyContent: "center",
  },
  contactCheckboxOn: {
    backgroundColor: "#3b82f6",
    borderColor: "#3b82f6",
  },
  contactCheckboxMark: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "700",
  },
  contactEmpty: {
    color: "#888",
    fontSize: 13,
    textAlign: "center",
    paddingVertical: 20,
  },
  shareCodeButton: {
    alignSelf: "stretch",
    borderWidth: 1,
    borderColor: "#3b82f6",
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: "center",
    marginTop: 4,
    marginBottom: 6,
  },
  shareCodeButtonText: {
    color: "#93c5fd",
    fontSize: 13,
    fontWeight: "600",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
});
