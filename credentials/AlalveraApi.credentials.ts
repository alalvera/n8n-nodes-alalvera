import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class AlalveraApi implements ICredentialType {
	name = 'alalveraApi';

	displayName = 'Alalvera API';

	icon: Icon = { light: 'file:../nodes/Alalvera/alalvera.svg', dark: 'file:../nodes/Alalvera/alalvera.dark.svg' };

	documentationUrl = 'https://alalvera.net/integrations/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'Integration Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'alv_live_...',
			description:
				'Made in your Alalvera account under Sources, SDK, by an owner or admin. It needs an active subscription.',
		},
	];
	// No address field, not even a hidden one: a field could be set (by an import or a colleague) to send the key
	// elsewhere when the credential is saved. Alalvera's API is fixed here and in the node.

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// `test: true` checks the key, the subscription and the body; nothing is stored, audited or counted.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.alalvera.net',
			url: '/v1/conversations',
			method: 'POST',
			body: {
				test: true,
				platform: 'n8n',
				external_id: 'n8n-credential-test',
				ended_at: '2026-01-01T00:00:01Z',
				messages: [
					{ id: '1', role: 'customer', text: 'Connection test', sent_at: '2026-01-01T00:00:00Z' },
					{ id: '2', role: 'bot', text: 'Connection test', sent_at: '2026-01-01T00:00:01Z' },
				],
			},
			json: true,
		},
	};
}
