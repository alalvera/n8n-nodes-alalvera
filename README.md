# n8n-nodes-alalvera

This is an n8n community node. It sends your AI chatbot's conversations to [Alalvera](https://alalvera.net) for continuous, independent oversight of what the bot tells your customers. Alalvera audits each conversation against your store's own rules, keeps a record of every audit, and reports only the errors it can prove, with their evidence.

[Installation](#installation) · [Operations](#operations) · [Credentials](#credentials) · [Usage](#usage) · [What is sent](#what-is-sent) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation. The package name is `n8n-nodes-alalvera`.

## Operations

**Conversation**

- **Send**: send a whole conversation, finished or still going. Each message has a `role` (`customer`, `bot` or `human_agent`; `user`, `assistant`, `ai`, `agent`, `staff` and `operator` are read too), its `text`, and if you have them an `id` and a time (`time`, `sent_at`, `sentAt` or `timestamp`). A time is ISO 8601 with its zone, such as `2026-11-30T10:05:00Z`; give every message its time, or none. While a conversation is still going, every message needs its `id`, because Alalvera adds new messages by their ID.
- **Send Chat Turn**: for a chatbot built in n8n. Put it after your AI Agent: it sends the customer's message and the AI's reply of one turn. Every turn of a chat carries the same session ID, and Alalvera audits the whole chat when it ends: when a turn says it is the last, or a day after the chat's last message. A chat that has ended takes no more turns; a new chat needs a new session ID.

The node passes its input item through and adds Alalvera's answer under `alalvera`, so a chat reply that comes after it is still the AI's. `alalvera.ok` is true when Alalvera stored the conversation (or already had it), and `alalvera.message` says what happened.

**A chat never waits for Alalvera.** Send Chat Turn tries once, for at most 5 seconds. If Alalvera cannot be reached, or refuses the turn, the chat goes on and the item says so with `alalvera.ok: false`. Send, which runs outside a chat, stops the run with the reason instead (unless the node is set to continue on fail).

The node is not a tool for an AI Agent: it refuses to run as one, because Alalvera takes only what your workflow hands it.

## Credentials

You need an Alalvera account with an active subscription.

1. In your Alalvera account open **Sources**, then **SDK**, and make an integration key. Only an owner or admin can, and the key is shown once.
2. In n8n create an **Alalvera API** credential and paste the key (it starts with `alv_live_`). Saving the credential checks the key and the subscription; nothing is stored or counted.

A key can be revoked in the same place in Alalvera and then stops working at once.

## Usage

**A chatbot built in n8n** (Chat Trigger, AI Agent):

1. Add **Alalvera** after the **AI Agent** and choose **Send Chat Turn**.
2. The defaults read the session ID and the customer's message from the trigger named *When chat message received*, and the reply from the AI Agent's `output`. Rename them if your nodes have other names.

**Any other chatbot**: hand the node one item per conversation with a `conversationId` and its `messages`, and choose **Send**.

Sending the same conversation again is safe: it is counted once. With Send, a busy answer or a lost connection is tried again up to three times, waiting as long as Alalvera asks and at most a minute. Any other answer stops with a plain reason, such as a wrong or revoked key or a subscription that is not active.

## What is sent

Only what your workflow hands the node: the conversation's ID, the messages with their roles, texts and times, and the bot's name. The node needs no access to your n8n, and Alalvera never reads your workflows. Only messages sent with the role `bot` are judged; a message from a person on your team (`human_agent`) never is. Alalvera removes email addresses, card numbers and phone numbers from the customer's and your team's messages before it stores them. See the [privacy policy](https://alalvera.net/privacy).

## Compatibility

Tested with self-hosted n8n 2.49.8. It uses no runtime dependencies.

## Resources

- [Alalvera and n8n](https://alalvera.net/integrations/n8n)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)

## Version history

- 0.1.2: same node; its descriptions say what Alalvera is for: continuous, independent oversight.
- 0.1.1: same node; releases go through npm trusted publishing with provenance.
- 0.1.0: first version: Send and Send Chat Turn.
