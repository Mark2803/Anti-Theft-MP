import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('«Готовые документы»: три подписанных + выписка, без лишнего', async () => {
  const { readyFolder, READY_DIR } = await import('../pc/sign.js');
  const root = mkdtempSync(path.join(os.tmpdir(), 'antivor-'));
  const dir = path.join(root, '2026-12-07', '01 lai tuo');
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(root, 'Полномочия'));
  writeFileSync(path.join(root, 'Полномочия', 'Выписка ЕГРЮЛ.pdf'), '%PDF-1.4 x');
  writeFileSync(path.join(root, 'Полномочия', 'ПРОЧТИ.txt'), 'x');
  const pdf = '%PDF-1.4\n1 0 obj << >> endobj\n';
  for (const f of ['претензия-подписана.pdf', 'доказательства.pdf', 'права-исходники.pdf']) writeFileSync(path.join(dir, f), pdf);
  for (const f of ['артикулы.txt', 'претензия.doc', 'подпись.json']) writeFileSync(path.join(dir, f), 'x');
  mkdirSync(path.join(dir, READY_DIR));
  writeFileSync(path.join(dir, READY_DIR, 'старый.pdf'), 'x');
  const r = readyFolder(dir, root);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(readdirSync(path.join(dir, READY_DIR)).sort(), ['Выписка ЕГРЮЛ.pdf', 'права-исходники.pdf', 'доказательства.pdf', 'претензия-подписана.pdf'].sort());
});
