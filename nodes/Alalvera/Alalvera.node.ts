import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleepUnlessExecutionCancelled } from 'n8n-workflow';

import {
	bodyBytes,
	buildChatTurn,
	buildConversation,
	type Built,
	type ConversationBody,
	MAX_ATTEMPTS,
	MAX_BODY_BYTES,
	readAnswer,
} from './body';

// Fixed here, never a setting: a field holding the address could be set, by an import or a colleague, to send the
// key elsewhere. The same address is in the credential's test request.
const API = 'https://api.alalvera.net';
const TIMEOUT_MS = 20_000;
// A chat turn sits before the customer's reply, so it gets one short try.
const CHAT_TIMEOUT_MS = 5_000;

// Programmatic, not declarative: the node passes its input item through unchanged (so a chat reply that follows it
// stays the AI's), retries only what can pass by itself while honouring Retry-After, and checks every message's role
// before anything is sent. Declarative routing does none of these.
export class Alalvera implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Alalvera',
		name: 'alalvera',
		icon: { light: 'file:alalvera.svg', dark: 'file:alalvera.dark.svg' },
		group: ['output'],
		version: [1],
		subtitle: '={{ $parameter["operation"] === "sendChatTurn" ? "Send chat turn" : "Send conversation" }}',
		description: 'Send your AI chatbot\'s conversations to Alalvera for continuous, independent oversight of what it tells customers',
		defaults: {
			name: 'Alalvera',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		// n8n's checks for n8n Cloud ask every node to say this, and only `true` is allowed. A workflow's AI Agent can then
		// be given it as a tool; it still sends only what that workflow hands it, with the store's own key.
		usableAsTool: true,
		credentials: [
			{
				name: 'alalveraApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Conversation', value: 'conversation' }],
				default: 'conversation',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['conversation'] } },
				options: [
					{
						name: 'Send',
						value: 'send',
						description: 'Send a whole conversation, finished or still going',
						action: 'Send a conversation',
					},
					{
						name: 'Send Chat Turn',
						value: 'sendChatTurn',
						description: 'Send one customer message and the AI\'s reply, from a chatbot built in n8n',
						action: 'Send a chat turn',
					},
				],
				default: 'send',
			},

			// Send
			{
				displayName: 'Conversation ID',
				name: 'conversationId',
				type: 'string',
				required: true,
				default: '={{ $json.conversationId }}',
				description: 'Your chatbot\'s ID for the conversation. Sending the same ID again is counted once.',
				displayOptions: { show: { operation: ['send'] } },
			},
			{
				displayName: 'Messages',
				name: 'messages',
				type: 'json',
				required: true,
				default: '={{ $json.messages }}',
				description:
					'A list of messages, each with a role and a text and, if you have them, an ID and a time. Role is customer, bot or human_agent (also user, assistant, ai, agent, staff, operator). Only messages with the role bot are judged; a person on your team (human_agent) never is.',
				displayOptions: { show: { operation: ['send'] } },
			},
			{
				displayName: 'Conversation Has Ended',
				name: 'conversationEnded',
				type: 'boolean',
				default: true,
				description:
					'Whether the conversation is finished. Turn it off to send a chat while it is still going; it is audited when you send it as ended, or a day after its last message.',
				displayOptions: { show: { operation: ['send'] } },
			},

			// Send chat turn
			{
				displayName: 'Session ID',
				name: 'sessionId',
				type: 'string',
				required: true,
				default: "={{ $('When chat message received').item.json.sessionId }}",
				description: 'The chat\'s session ID. Every turn of one chat must carry the same one.',
				displayOptions: { show: { operation: ['sendChatTurn'] } },
			},
			{
				displayName: 'Customer Message',
				name: 'customerMessage',
				type: 'string',
				typeOptions: { rows: 2 },
				default: "={{ $('When chat message received').item.json.chatInput }}",
				description: 'What the customer wrote in this turn',
				displayOptions: { show: { operation: ['sendChatTurn'] } },
			},
			{
				displayName: 'Bot Reply',
				name: 'botReply',
				type: 'string',
				typeOptions: { rows: 2 },
				required: true,
				default: '={{ $json.output }}',
				description: 'What your AI answered in this turn. This is the text Alalvera judges.',
				displayOptions: { show: { operation: ['sendChatTurn'] } },
			},

			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Bot Name',
						name: 'botName',
						type: 'string',
						default: 'n8n',
						description: 'The name your chatbot has in Alalvera, for example Support bot',
					},
					{
						displayName: 'End Conversation After This Turn',
						name: 'endConversation',
						type: 'boolean',
						default: false,
						description: 'Whether this turn is the chat\'s last. Without it the chat is audited a day after its last message.',
						displayOptions: { show: { '/operation': ['sendChatTurn'] } },
					},
					{
						// Text, not n8n's date picker: the picker gives a time without its zone, which would be read in this
						// machine's zone and judged against the rule in force at another moment.
						displayName: 'Ended At',
						name: 'endedAt',
						type: 'string',
						default: '',
						placeholder: '2026-11-30T10:05:00Z',
						description: 'When the conversation ended, as an ISO 8601 time with its zone. Empty means now.',
						displayOptions: { show: { '/operation': ['send'] } },
					},
					{
						displayName: 'Started At',
						name: 'startedAt',
						type: 'string',
						default: '',
						placeholder: '2026-11-30T10:00:00Z',
						description: 'The time of every message when none has its own, as an ISO 8601 time with its zone. Empty means now.',
						displayOptions: { show: { '/operation': ['send'] } },
					},
					{
						displayName: 'Turn ID',
						name: 'turnId',
						type: 'string',
						default: '',
						description: 'Your own ID for this turn, if you have one. Empty means one made from this run.',
						displayOptions: { show: { '/operation': ['sendChatTurn'] } },
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const node = this.getNode();
		// An AI Agent's tool is n8n's copy of a node under the type <name>Tool. Alalvera takes only what the workflow
		// hands it, never what a model writes or a customer's text could steer, so as a tool it refuses to send.
		if (node.type.endsWith('Tool')) {
			throw new NodeOperationError(node, 'Alalvera is not a tool for an AI Agent: put the Alalvera node after the AI Agent in the workflow instead.');
		}
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const executionId = this.getExecutionId();

		for (let i = 0; i < items.length; i++) {
			const operation = this.getNodeParameter('operation', i) as string;
			const options = this.getNodeParameter('options', i, {}) as IDataObject;
			const pass = (alalvera: IDataObject): INodeExecutionData => ({
				json: { ...items[i].json, alalvera },
				...(items[i].binary ? { binary: items[i].binary } : {}),
				pairedItem: { item: i },
			});
			const now = new Date();

			if (operation === 'sendChatTurn') {
				// The chat's reply comes after this node, so the customer waits for it: one short try, and a turn that
				// cannot reach Alalvera is noted on the item, never a stopped chat (the bot must never wait for us).
				const runIndex = Number(this.getWorkflowDataProxy(i).$runIndex ?? 0);
				const ownTurnId = typeof options.turnId === 'string' ? options.turnId.trim() : '';
				const built = buildChatTurn(
					{
						sessionId: this.getNodeParameter('sessionId', i),
						customerMessage: this.getNodeParameter('customerMessage', i, ''),
						botReply: this.getNodeParameter('botReply', i),
						turnId: ownTurnId || (executionId ? `${executionId}-${node.id}-${runIndex}-${i}` : ''),
						endConversation: options.endConversation === true,
						botName: options.botName,
					},
					now,
				);
				if (!built.ok) {
					returnData.push(pass({ ok: false, message: built.message }));
					continue;
				}
				const sent = await send(this, built.body, 1, CHAT_TIMEOUT_MS);
				// A chat Alalvera has already ended (by a turn that said so, or a day after its last message) takes no
				// more turns: the server answers as for a repeat, and this turn is not in what it audits.
				if (sent.ok && sent.answer.duplicate === true) {
					returnData.push(pass({ ...sent.answer, ok: false, message: 'This chat had already ended in Alalvera, so this turn was not added. A new chat needs a new Session ID.' }));
					continue;
				}
				returnData.push(pass(sent.ok ? sent.answer : { ok: false, status: sent.status, message: sent.message }));
				continue;
			}

			let built: Built = buildConversation(
				{
					conversationId: this.getNodeParameter('conversationId', i),
					messages: this.getNodeParameter('messages', i),
					conversationEnded: this.getNodeParameter('conversationEnded', i, true) as boolean,
					botName: options.botName,
					endedAt: options.endedAt,
					startedAt: options.startedAt,
				},
				now,
			);
			if (built.ok && bodyBytes(built.body) > MAX_BODY_BYTES) {
				built = { ok: false, message: 'The conversation is larger than Alalvera accepts (1 MB)' };
			}
			if (!built.ok) {
				if (this.continueOnFail()) {
					returnData.push(pass({ ok: false, message: built.message }));
					continue;
				}
				throw new NodeOperationError(node, built.message, { itemIndex: i });
			}

			const sent = await send(this, built.body, MAX_ATTEMPTS, TIMEOUT_MS);
			if (!sent.ok) {
				if (this.continueOnFail()) {
					returnData.push(pass({ ok: false, status: sent.status, message: sent.message }));
					continue;
				}
				throw new NodeApiError(node, { message: sent.message, httpCode: sent.status === null ? null : String(sent.status) } as JsonObject, {
					message: sent.message,
					itemIndex: i,
				});
			}
			returnData.push(pass(sent.answer));
		}
		return [returnData];
	}
}

/** `answer` carries Alalvera's own answer with `ok` (false when Alalvera took it but kept nothing) and `message`. */
type Sent = { ok: true; answer: IDataObject } | { ok: false; status: number | null; message: string };

async function send(ctx: IExecuteFunctions, body: ConversationBody, maxAttempts: number, timeout: number): Promise<Sent> {
	const request: IHttpRequestOptions = {
		method: 'POST',
		url: `${API}/v1/conversations`,
		body,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		timeout,
	};
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		let status: number | null = null;
		let answerBody: unknown;
		let retryAfter: unknown;
		let cause: string | undefined;
		try {
			const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'alalveraApi', request)) as {
				statusCode: number;
				body: unknown;
				headers: Record<string, unknown>;
			};
			status = response.statusCode;
			answerBody = response.body;
			retryAfter = response.headers?.['retry-after'];
		} catch (error) {
			// No answer at all. Only the error's code is kept: its message could carry the request, and with it the key.
			const code = (error as { code?: unknown }).code;
			cause = typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? code : undefined;
		}
		const read = readAnswer(status, answerBody, retryAfter, attempt, maxAttempts, cause);
		if (read.kind === 'ok') return { ok: true, answer: { ...(read.answer as IDataObject), ok: true, message: read.message } };
		if (read.kind === 'skipped') return { ok: true, answer: { ...(read.answer as IDataObject), ok: false, message: read.message } };
		if (read.kind === 'fail') return { ok: false, status: read.status, message: read.message };
		// An n8n older than this wait (n8n-workflow without it) cannot wait here: say so rather than fail on it.
		if (typeof sleepUnlessExecutionCancelled !== 'function') {
			return { ok: false, status, message: `${read.message.split(';')[0]}; this n8n cannot wait inside a node, so run it again in a minute.` };
		}
		// n8n's own wait: a run stopped by its user stops waiting at once.
		await sleepUnlessExecutionCancelled(ctx, read.waitSeconds * 1000);
	}
	// Not reached: readAnswer never asks for a retry on the last attempt.
	return { ok: false, status: null, message: `Alalvera could not be reached after ${maxAttempts} tries.` };
}
