// Builds the body of Alalvera's POST /v1/conversations and reads its answer. Pure functions that return their
// problems instead of throwing, so the node turns each into n8n's own error and they are tested without n8n
// (test/n8n-node-body.test.ts in Alalvera's repository).

export type Role = 'customer' | 'bot' | 'human_agent';

export interface Message {
	id: string;
	role: Role;
	text: string;
	sent_at: string;
}

export interface ConversationBody {
	platform: string;
	external_id: string;
	ended_at: string | null;
	messages: Message[];
}

/** A mistake in what the workflow handed the node: nothing is sent, and the node says this. */
export interface Problem {
	ok: false;
	message: string;
}

export type Built = { ok: true; body: ConversationBody } | Problem;

const problem = (message: string): Problem => ({ ok: false, message });
const isProblem = (value: unknown): value is Problem =>
	typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false;

// The workflow says who wrote each message. Only `bot` is judged; a person on the team is never judged, so every
// name a flow may use for a person maps to human_agent, and nothing is guessed: an unknown role stops the run.
const ROLES: Record<string, Role> = {
	customer: 'customer',
	user: 'customer',
	visitor: 'customer',
	human: 'customer',
	bot: 'bot',
	assistant: 'bot',
	ai: 'bot',
	chatbot: 'bot',
	human_agent: 'human_agent',
	agent: 'human_agent',
	staff: 'human_agent',
	operator: 'human_agent',
};

// The keys a message's time is read from; any other key is not a time, and mixing timed and untimed messages stops.
const TIME_KEYS = ['time', 'sent_at', 'sentAt', 'timestamp'] as const;

// The API's own limits (a request at most 1 MB; platform 100, external_id 500 and a message id 200 characters).
export const MAX_BODY_BYTES = 1_000_000;
const MAX_PLATFORM = 100;
const MAX_CONVERSATION_ID = 500;
const MAX_MESSAGE_ID = 200;

/** NUL is refused by the API, and half of a UTF-16 pair cannot be stored, so both are made safe before sending. */
export function clean(value: string): string {
	return value
		.split('\u0000')
		.join('')
		.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

function present(value: unknown): boolean {
	return value !== undefined && value !== null && String(value).trim() !== '';
}

// As Alalvera's own intake reads a time: ISO 8601 with its zone, every calendar field as written. A time without a
// zone would be read in the n8n machine's zone and judged against the rule in force at another moment, so it stops.
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(?:[Zz]|([+-])(\d{2})(?::?(\d{2}))?)$/;
const MAX_OFFSET_MINUTES = 14 * 60;
const daysIn = (year: number, month: number): number =>
	month === 2 ? ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

/** A time as an ISO string in UTC: from a Date, a Luxon DateTime (what n8n's expressions give), or ISO text with a zone. */
export function timeOf(value: unknown, what: string): string | Problem {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? problem(`${what} is not a valid time`) : value.toISOString();
	}
	if (typeof value === 'object' && value !== null && typeof (value as { toISO?: unknown }).toISO === 'function') {
		const iso = (value as { toISO: () => unknown }).toISO();
		return typeof iso === 'string' ? timeOf(iso, what) : problem(`${what} is not a valid time`);
	}
	const text = typeof value === 'string' ? value.trim() : '';
	const m = ISO_TIME.exec(text);
	const bad = problem(`${what} must be an ISO 8601 time with its zone, like 2026-11-30T10:05:00Z, got ${JSON.stringify(value)}`);
	if (!m) return bad;
	const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [number, number, number, number, number];
	const second = Number(m[6] ?? 0);
	const offset = m[8] ? (Number(m[9]) * 60 + Number(m[10] ?? 0)) * (m[8] === '-' ? -1 : 1) : 0;
	if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || hour > 23 || minute > 59 || second > 59) return bad;
	if (Math.abs(offset) > MAX_OFFSET_MINUTES || Number(m[10] ?? 0) > 59) return bad;
	const ms = Date.parse(text.replace(' ', 'T'));
	return Number.isNaN(ms) ? bad : new Date(ms).toISOString();
}

function platformOf(botName: unknown): string | Problem {
	const name = present(botName) ? clean(String(botName).trim()) : 'n8n';
	if (name.length > MAX_PLATFORM) return problem(`Bot Name is longer than ${MAX_PLATFORM} characters`);
	return name;
}

function conversationIdOf(value: unknown, what: string): string | Problem {
	if (!present(value)) return problem(`${what} is empty`);
	const id = clean(String(value).trim());
	// Cutting a long ID short could join two conversations into one, so it is refused instead.
	if (id.length > MAX_CONVERSATION_ID) return problem(`${what} is longer than ${MAX_CONVERSATION_ID} characters`);
	return id;
}

function messagesOf(value: unknown): unknown[] | Problem {
	let list = value;
	if (typeof list === 'string') {
		try {
			list = JSON.parse(list);
		} catch {
			return problem('Messages is not a list: it must be JSON like [{"role": "customer", "text": "..."}]');
		}
	}
	if (!Array.isArray(list) || list.length === 0) return problem('Messages must be a list with at least one message');
	return list;
}

export interface SendInput {
	conversationId: unknown;
	messages: unknown;
	conversationEnded: boolean;
	botName?: unknown;
	endedAt?: unknown;
	startedAt?: unknown;
}

/** A whole conversation, finished or still going: each message { id?, role, text, time? }. */
export function buildConversation(input: SendInput, now: Date): Built {
	const platform = platformOf(input.botName);
	if (isProblem(platform)) return platform;
	const externalId = conversationIdOf(input.conversationId, 'Conversation ID');
	if (isProblem(externalId)) return externalId;
	const fallbackTime = present(input.startedAt) ? timeOf(input.startedAt, 'Started At') : now.toISOString();
	if (isProblem(fallbackTime)) return fallbackTime;
	let endedAt: string | null = null;
	if (input.conversationEnded) {
		const ended = present(input.endedAt) ? timeOf(input.endedAt, 'Ended At') : now.toISOString();
		if (isProblem(ended)) return ended;
		endedAt = ended;
	}
	const list = messagesOf(input.messages);
	if (isProblem(list)) return list;

	const records = list.map((raw) => (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>);
	const timeKey = (m: Record<string, unknown>) => TIME_KEYS.find((key) => present(m[key]));
	const timed = records.filter((m) => timeKey(m) !== undefined).length;
	const ids = new Set<string>();
	const messages: Message[] = [];
	for (let i = 0; i < records.length; i++) {
		const m = records[i] as Record<string, unknown>;
		const role = ROLES[String(m.role ?? '').trim().toLowerCase()];
		if (!role) return problem(`messages[${i}].role must be customer, bot or human_agent, got ${JSON.stringify(m.role)}`);
		if (typeof m.text !== 'string') return problem(`messages[${i}].text must be text`);
		// While a chat is going Alalvera adds messages by their ID, so a position would name another message next time.
		if (!input.conversationEnded && !present(m.id)) {
			return problem(`messages[${i}].id is needed while the conversation is still going: Alalvera adds new messages by their ID`);
		}
		const id = clean(present(m.id) ? String(m.id) : String(i + 1));
		if (id.length > MAX_MESSAGE_ID) return problem(`messages[${i}].id is longer than ${MAX_MESSAGE_ID} characters`);
		if (ids.has(id)) return problem(`messages[${i}].id ${JSON.stringify(id)} is used twice in this conversation`);
		ids.add(id);
		const key = timeKey(m);
		if (key === undefined && timed > 0) {
			return problem(`messages[${i}] has no time while other messages have one: give every message its time (time, sent_at, sentAt or timestamp), or none`);
		}
		const sentAt = key === undefined ? fallbackTime : timeOf(m[key], `messages[${i}].${key}`);
		if (isProblem(sentAt)) return sentAt;
		messages.push({ id, role, text: clean(m.text), sent_at: sentAt });
	}
	return { ok: true, body: { platform, external_id: externalId, ended_at: endedAt, messages } };
}

export interface ChatTurnInput {
	sessionId: unknown;
	customerMessage: unknown;
	botReply: unknown;
	/** Unique to this turn: the execution, the node, its run and the item, so a retry of the same run is one turn. */
	turnId: string;
	endConversation: boolean;
	botName?: unknown;
}

/**
 * One turn of a chatbot built in n8n: the customer's message and the AI's reply. Each turn is sent while the chat
 * is still going; Alalvera adds it to the conversation by its session ID and audits the whole chat when it ends
 * (when a turn says it is the last, or a day after the chat's last message).
 */
export function buildChatTurn(input: ChatTurnInput, now: Date): Built {
	if (typeof input.botReply !== 'string' || input.botReply.trim() === '') {
		return problem("Bot Reply is empty: map the AI Agent's answer, for example {{ $json.output }}");
	}
	if (present(input.customerMessage) && typeof input.customerMessage !== 'string') {
		return problem('Customer Message must be text');
	}
	if (!present(input.turnId)) return problem('Turn ID is empty');
	const platform = platformOf(input.botName);
	if (isProblem(platform)) return platform;
	const externalId = conversationIdOf(input.sessionId, 'Session ID');
	if (isProblem(externalId)) return externalId;
	const at = now.getTime();
	const turn = clean(String(input.turnId).trim());
	const messages: Message[] = [];
	if (present(input.customerMessage)) {
		// The customer wrote first; a millisecond earlier keeps the order wherever messages are sorted by time.
		messages.push({ id: `${turn}-customer`, role: 'customer', text: clean(String(input.customerMessage)), sent_at: new Date(at - 1).toISOString() });
	}
	messages.push({ id: `${turn}-bot`, role: 'bot', text: clean(input.botReply), sent_at: new Date(at).toISOString() });
	for (const m of messages) {
		if (m.id.length > MAX_MESSAGE_ID) return problem(`the message ID ${JSON.stringify(m.id)} is longer than ${MAX_MESSAGE_ID} characters`);
	}
	return { ok: true, body: { platform, external_id: externalId, ended_at: input.endConversation ? now.toISOString() : null, messages } };
}

/** The body's size in UTF-8 bytes, as the API's 1 MB limit counts it (counted here: n8n nodes get no DOM or Node types). */
export function bodyBytes(body: ConversationBody): number {
	let bytes = 0;
	for (const char of JSON.stringify(body)) {
		const code = char.codePointAt(0) ?? 0;
		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
	}
	return bytes;
}

export type Answer =
	/** Stored, or already stored: `answer` is Alalvera's own body. */
	| { kind: 'ok'; answer: Record<string, unknown>; message: string }
	/** Taken but not stored (Alalvera skipped it): not an error, but nothing will be audited. */
	| { kind: 'skipped'; answer: Record<string, unknown>; message: string }
	| { kind: 'retry'; waitSeconds: number; message: string }
	| { kind: 'fail'; status: number | null; message: string };

export const MAX_ATTEMPTS = 3;
const MAX_WAIT_SECONDS = 60;

/**
 * Reads Alalvera's answer. Retries only what can pass by itself (429, 5xx, no answer at all), waiting as long as
 * Alalvera asks and at most a minute, and only while attempts are left; anything else stops with a plain reason,
 * because sending it again would not change the answer. `cause` is the network error's code when nothing answered.
 */
export function readAnswer(status: number | null, body: unknown, retryAfter: unknown, attempt: number, maxAttempts: number, cause?: string): Answer {
	const answer = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
	const said = typeof answer.message === 'string' ? answer.message : typeof answer.error === 'string' ? answer.error : '';
	if (status !== null && status >= 200 && status < 300) {
		if (answer.status === 'queued') {
			return { kind: 'ok', answer, message: answer.duplicate === true ? 'Alalvera already had this conversation; it is counted once.' : 'Alalvera accepted the conversation.' };
		}
		if (answer.status === 'open') {
			return {
				kind: 'ok',
				answer,
				message: answer.appended === 0 ? 'Alalvera already had every message of this delivery; nothing new was added.' : 'Alalvera added it to the conversation; the whole chat is audited when it ends.',
			};
		}
		if (answer.status === 'test_ok') return { kind: 'ok', answer, message: 'Alalvera checked the key and the subscription; nothing was stored.' };
		if (answer.status === 'skipped') {
			const why = typeof answer.reason === 'string' ? answer.reason : said;
			return { kind: 'skipped', answer, message: `Alalvera did not keep it${why ? `: ${why}` : ''}.` };
		}
		// A page from something between n8n and Alalvera (a proxy, a captive portal) is not Alalvera's answer.
		return { kind: 'fail', status, message: `Alalvera's answer was not understood (HTTP ${status}): is something between n8n and Alalvera answering instead?` };
	}
	const retryable = status === null || status === 429 || status >= 500;
	if (retryable && attempt < maxAttempts) {
		const asked = Number(retryAfter);
		const waitSeconds = Math.min(Number.isFinite(asked) && asked > 0 ? Math.ceil(asked) : 5 * attempt, MAX_WAIT_SECONDS);
		return { kind: 'retry', waitSeconds, message: `Alalvera answered ${status ?? 'nothing'}; trying again in ${waitSeconds} s (attempt ${attempt} of ${maxAttempts}).` };
	}
	const tries = maxAttempts === 1 ? '' : ` after ${maxAttempts} tries`;
	const field = typeof answer.field === 'string' ? ` (field ${answer.field})` : '';
	const why: Record<number, string> = {
		400: `Alalvera could not read the conversation${field}${said ? `: ${said}` : ''}.`,
		401: 'Alalvera does not know this key: it is wrong, revoked or malformed. Check the Alalvera credential and paste the key alone, starting with alv_live_.',
		402: 'Your Alalvera subscription is not active, so new conversations are not accepted.',
		409: 'Your Alalvera account is scheduled for deletion, so nothing new is kept.',
		413: 'The conversation is larger than Alalvera accepts.',
	};
	const message =
		status === null
			? `Alalvera could not be reached${tries}${cause ? ` (${cause})` : ''}.`
			: (why[status] ?? `Alalvera answered ${status}${said ? ` (${said})` : ''}${retryable ? tries : ''}.`);
	return { kind: 'fail', status, message };
}
