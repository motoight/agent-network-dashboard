import { primaryCommand, type ChatCapacity } from './chat-sessions';
import { object, validId } from './task-progress';

export type Upload = { file_id: string; name: string; mime?: string; size?: number };
export type AutoHint = { node: string; kind: 'images' | 'attachments' };
export type Plan = { mode: 'auto' | 'primary' | 'pinned' | 'command'; hint?: AutoHint };
type Draft = { name: string; type: string };

const readableTypes = new Set(['application/json', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/bmp', 'image/gif', 'image/jpeg', 'image/png', 'image/webp', 'text/csv', 'text/markdown', 'text/plain']);
function readable({ name, type }: Draft) {
  const mime = type.split(';')[0].trim().toLowerCase();
  return readableTypes.has(mime) || /\.(?:bmp|csv|docx|gif|jpe?g|json|md|pdf|png|txt|webp)$/i.test(name)
    || ((!mime || mime === 'application/octet-stream') && !!name.trim() && !/[.\\/]/.test(name));
}
function eligible(files: Draft[], kind: AutoHint['kind']) {
  return files.length > 0 && files.length <= 6 && (kind === 'images'
    ? files.every(f => /^image\/(?:png|jpeg|webp)$/i.test(f.type)) : files.every(readable));
}
const quote = /^\s*「[^\n]*」\s*\n/;

export function nextMessage(state: ChatCapacity | undefined, node: string | undefined, text: string,
  files: Draft[], primary: boolean): Plan | undefined {
  if (!state?.enabled || !validId(node)) return;
  if (primaryCommand.test(text)) return { mode: 'command' };
  if (/^\s*(?:@\S+\s+|\/\S+)/.test(text)) return; // never route a redirected message or rewrite a command
  if (!files.length) return { mode: primary ? 'primary' : 'auto' };
  const kind = state.images && eligible(files, 'images') ? 'images'
    : state.attachments && eligible(files, 'attachments') ? 'attachments' : null;
  if (!kind || quote.test(text)) return { mode: 'pinned' };
  return primary ? { mode: 'primary' } : { mode: 'auto', hint: { node, kind } };
}

// Derive the only allowed wire field from uploaded descriptors. The browser
// never supplies a count or arbitrary task metadata. The node still resolves
// each input and checks the recipient, type and attachment version.
export function uploadMeta(hint: unknown, files: unknown, text: string) {
  if (!object(hint) || !validId(hint.node) || (hint.kind !== 'images' && hint.kind !== 'attachments')
    || !Array.isArray(files) || files.length > 6 || primaryCommand.test(text) || quote.test(text)
    || /^\s*[@/]/.test(text)) return {};
  const ids = new Set<string>();
  const descriptors: Draft[] = [];
  for (const f of files) {
    if (!object(f) || !validId(f.file_id) || ids.has(f.file_id) || typeof f.name !== 'string') return {};
    ids.add(f.file_id);
    descriptors.push({ name: f.name, type: typeof f.mime === 'string' ? f.mime : '' });
  }
  if (!eligible(descriptors, hint.kind)) return {};
  const key = hint.kind === 'images' ? 'parallel_images' : 'parallel_attachments';
  return { [key]: { node_id: hint.node, count: files.length } };
}

// Explain only a submitted route. A new draft or an unverified file label
// cannot tell us why an earlier message is waiting.
export function pinnedToPrimary(text: string, meta: string | null | undefined, node: string) {
  if (primaryCommand.test(text)) return true;
  if (!meta) return false;
  try {
    const data: unknown = JSON.parse(meta);
    return object(data) && validId(node) && Array.isArray(data.attachments) && data.attachments.length > 0
      && data.attachments.every(f => object(f) && validId(f.file_id))
      && !('parallel_attachments' in data) && !('parallel_images' in data);
  } catch { return false; }
}
