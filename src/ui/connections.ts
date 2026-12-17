import { isIP } from 'node:net';
import {
  adapterFields,
  boolFields,
  checkText,
  commonFields,
  connectionFields,
  limitFields,
  newConnection,
  numberFields,
  parseFields,
  ruleFields,
  securityFields,
  sshFields,
  type BulkAction,
  type BulkOutcome,
  type ConnectionDraft,
  type Connections,
} from '../management/connections.js';
import type { SecretRef } from '../credentials/providers.js';
import { reduce } from './reduce.js';
import { initialView, type ViewState } from './model.js';
import { parseUri } from './import.js';
import { adapterNames } from './menu.js';

export const adapters = adapterNames;
export type ConnectionIntent =
  | { type: 'new'; adapter: (typeof adapters)[number] }
  | { type: 'uri'; value: string }
  | { type: 'edit' | 'duplicate'; id: string }
  | { type: 'set'; field: string; value: string }
  | { type: 'credential'; slot: 'database' | 'ssh'; ref?: SecretRef }
  | { type: 'group'; name: string }
  | { type: 'review'; groupId?: string; action: BulkAction }
  | { type: 'confirm'; ids: string[] }
  | { type: 'save' | 'cancel' };

interface Option {
  id: string;
  name: string;
}
interface Catalog {
  policies?: Option[];
  redactions?: Option[];
  profiles?: Option[];
  credentials?: (Option & { ref: SecretRef })[];
}
const metadata = ['name', 'enabled', 'groupId', 'policyId', 'sshProfileId'];
/** Service-side session. Only pass URI input from a trusted masked local prompt. */
export function connectionForm(manager: Connections, catalog: () => Catalog = () => ({})) {
  let row: ConnectionDraft | undefined;
  let fields: Record<string, string> = {};
  let expected = manager.revision();
  let review: ReturnType<Connections['reviewGroup']> | undefined;
  let outcomes: BulkOutcome[] = [];
  let notice = '';
  function start(draft?: ConnectionDraft) {
    row = draft;
    review = undefined;
    outcomes = [];
    notice = '';
    expected = manager.revision();
    fields = row
      ? {
          ...connectionFields(row),
          name: row.name,
          enabled: String(row.enabled),
          policyId: row.policyId,
          redactionId: row.redactionId ?? 'secrets',
          allowReveal: String(row.allowReveal === true),
          groupId: row.groupId ?? '',
          sshProfileId: row.sshProfileId ?? '',
        }
      : {};
  }
  function keys() {
    return [
      ...metadata,
      ...adapterFields(fields.type),
      ...commonFields,
      ...sshFields,
      'redactionId',
      'allowReveal',
      ...ruleFields,
      ...limitFields,
      ...securityFields,
    ];
  }
  function view(state: ViewState = initialView()) {
    const groups = manager.groups();
    const choices = catalog();
    const options: Record<string, Option[]> = {
      redactionId: choices.redactions ?? [],
      allowReveal: [
        { id: 'false', name: 'false' },
        { id: 'true', name: 'true' },
      ],
      policyId: [{ id: 'read-only', name: 'Read-only' }, ...(choices.policies ?? [])],
      groupId: [{ id: '', name: 'Ungrouped' }, ...groups],
      sshProfileId: [{ id: '', name: 'None' }, ...(choices.profiles ?? [])],
    };
    const items = manager.list().map((r) => ({
      id: r.id,
      name: r.name,
      revision: r.revision,
      summary: [
        r.config.type,
        r.enabled ? 'Enabled' : 'Disabled',
        groups.find((g) => g.id === r.groupId)?.name ?? 'Ungrouped',
      ].join(' · '),
      details: [
        r.config.select_only ? 'Read-only ceiling' : 'Subject to policy',
        r.policyId,
        r.config.host ?? r.config.file ?? '',
        ...Object.entries({ ...r.security, ...r.extension }).map(([k, v]) => k + ' ' + v),
      ],
    }));
    return structuredClone({
      list: reduce(state, { type: 'refresh', screen: 'connections', items }),
      groups,
      revision: expected,
      review,
      outcomes,
      notice:
        fields.type === 'mysql' &&
        fields.ssl === 'true' &&
        fields.ssl_verify !== 'false' &&
        isIP(fields.host ?? '')
          ? 'Use a DNS name for verified MySQL TLS.'
          : notice,
      adapters,
      actions: review
        ? ['confirm', 'cancel']
        : row
          ? ['set', 'credential', 'save', 'cancel']
          : ['new', 'uri', 'edit', 'duplicate', 'group', 'review'],
      editor: row && {
        id: row.id,
        adapter: fields.type,
        credentials: row.credentials,
        available: choices.credentials ?? [],
        fields: keys().map((key) => ({
          key,
          label: key.replaceAll('_', ' '),
          value: fields[key] ?? '',
          kind:
            key in options
              ? 'select'
              : key === 'enabled' || boolFields.includes(key)
                ? 'boolean'
                : numberFields.includes(key)
                  ? 'number'
                  : 'text',
          options: options[key],
        })),
      },
    });
  }
  function prepareSave() {
    if (!row) throw Error('Select a connection');
    const { name, enabled, groupId, policyId, redactionId, allowReveal, sshProfileId, ...config } =
      fields;
    const draft = {
      ...row,
      name,
      enabled: enabled === 'true',
      groupId: groupId || undefined,
      policyId,
      redactionId,
      allowReveal: allowReveal === 'true',
      sshProfileId: sshProfileId || undefined,
      ...parseFields(config, row.credentials),
    };
    const revision = expected;
    const proposal = structuredClone(draft);
    return () => manager.saveConnection(proposal, revision);
  }
  async function dispatch(input: ConnectionIntent) {
    switch (input.type) {
      case 'cancel':
        start();
        break;
      case 'new':
        start(newConnection(input.adapter));
        break;
      case 'uri':
        start(parseUri(input.value));
        notice = 'Passwords are discarded. Select a credential separately.';
        break;
      case 'edit':
        start(manager.get(input.id));
        break;
      case 'duplicate':
        start(manager.duplicate(input.id));
        notice = 'Select credentials again.';
        break;
      case 'group':
        manager.createGroup(input.name, expected);
        start();
        break;
      case 'review':
        start();
        review = manager.reviewGroup(input.groupId, input.action);
        break;
      case 'confirm': {
        if (!review) throw Error('Review affected connections first');
        const result = await manager.bulk({ ...review, ids: input.ids });
        start();
        outcomes = result;
        break;
      }
      case 'credential':
        if (!row || !['database', 'ssh'].includes(input.slot)) throw Error('Select a connection');
        if (input.ref)
          row.credentials[input.slot] = { provider: input.ref.provider, id: input.ref.id };
        else delete row.credentials[input.slot];
        break;
      case 'set':
        if (!row || !keys().includes(input.field)) throw Error('Unknown field');
        checkText(input.value);
        if (input.field === 'enabled' && !['true', 'false'].includes(input.value))
          throw Error('Choose enabled or disabled');
        if (input.value === '' && !metadata.includes(input.field)) delete fields[input.field];
        else fields[input.field] = input.value;
        break;
      case 'save': {
        await prepareSave()();
        start();
        break;
      }
    }
    return view();
  }
  return {
    dispatch,
    view,
    prepareSave,
    discard: () => {
      row = undefined;
      fields = {};
      review = undefined;
      outcomes = [];
      notice = '';
    },
  };
}
