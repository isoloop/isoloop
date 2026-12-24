// The Record panel's size row, with and without a Blob or File in the value.
import type { InspectRecord } from '@isoloop/protocol';
import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { RecordDetail } from './record-detail';

const record: InspectRecord = {
  topic: 'file.opened',
  offset: 0,
  ts: 0,
  producer: 'host',
  bytes: 28,
  preview: '{"file":File(62914560)}',
  truncated: false,
};

let host: HTMLElement | undefined;
function size(r: InspectRecord): string | null | undefined {
  host = document.createElement('div');
  document.body.append(host);
  render(<RecordDetail r={r} />, host);
  const row = [...host.querySelectorAll('.dt-rec-row')].find(
    (x) => x.querySelector('dt')?.textContent === 'Size',
  );
  return row?.querySelector('dd')?.textContent;
}
afterEach(() => {
  host?.remove();
});

describe('record detail', () => {
  it('shows the size of a File beside the estimate', () => {
    expect(size({ ...record, blobBytes: 62_914_560 })).toBe('28 B + 60.0 MB blob');
  });

  it('shows the estimate alone when there is none', () => {
    expect(size({ ...record, preview: '{"id":1}' })).toBe('28 B');
  });
});
