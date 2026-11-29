import { describe, expect, it } from 'vitest';
import * as iconv from 'iconv-lite';
import {
  IconvEncodingDetector,
  LegacyVietnameseEncoding,
  WarningCode,
  decodeTcvn3,
  decodeVni,
  detectLegacyVietnamese,
  scoreText,
} from '../../../../src/modules/dataset';
import { expectedEncodings, fixture, readTables } from '../../../support/datasetFixture';

const detector = new IconvEncodingDetector();

/** U5 / AC1b: every encoding of the fixture matrix decodes to the expected text (after NFC). */
describe('dataset encodings (U5, AC1b)', () => {
  const expected = expectedEncodings();

  it.each(Object.entries(expected))('%s decodes to the expected text', async (file, text) => {
    const { tables } = await readTables(file);
    const cells = tables.flatMap((t) => t.rows.flatMap((r) => r.o)).join('|');
    expect(cells).toContain(text);
  });

  it('covers every encoding the plan lists', () => {
    expect(Object.keys(expected).sort()).toEqual(expect.arrayContaining([
      'enc-utf8.csv', 'enc-utf8-bom.csv', 'enc-utf8-nfd.csv', 'enc-utf16le-bom.csv', 'enc-utf16be-bom.csv', 'enc-utf16le-nobom.csv',
      'enc-utf32le-bom.csv', 'enc-utf32be-bom.csv', 'enc-windows1252.csv', 'enc-windows1258.csv', 'enc-iso88591.csv', 'enc-iso88592.csv',
      'enc-shiftjis.csv', 'enc-gb18030.csv', 'enc-big5.csv', 'enc-euckr.csv', 'enc-koi8r.csv', 'enc-tcvn3.csv', 'enc-vni.csv',
    ]));
  });

  it('names the encoding it used and flags the legacy Vietnamese ones', async () => {
    expect((await readTables('enc-tcvn3.csv')).encoding).toBe(LegacyVietnameseEncoding.TCVN3);
    expect((await readTables('enc-vni.csv')).encoding).toBe(LegacyVietnameseEncoding.VNI);
    expect((await readTables('enc-tcvn3.csv')).warnings).toContain(WarningCode.LEGACY_VIETNAMESE_ENCODING);
    expect((await readTables('enc-windows1258.csv')).encoding).toBe('windows-1258');
    expect((await readTables('enc-shiftjis.csv')).encoding).toBe('shift_jis');
    expect((await readTables('enc-utf16le-bom.csv')).encoding).toBe('utf-16le (BOM)');
  });

  it('NFD and NFC Vietnamese compare equal after decoding (distinct / top-k / FK rely on it)', () => {
    const nfc = detector.decode(fixture('enc-utf8.csv')).text;
    const nfd = detector.decode(fixture('enc-utf8-nfd.csv')).text;
    expect(nfd).toBe(nfc);
  });

  it('broken bytes warn instead of crashing', async () => {
    const result = await readTables('enc-broken-utf8.csv');
    expect(result.warnings).toContain(WarningCode.REPLACEMENT_CHARACTERS);
    expect(result.tables[0].rows[0].o[1]).toBe('Hà Nội');
  });

  it('a forced encoding (client / dataset_reingest) wins over detection', () => {
    expect(detector.decode(fixture('enc-tcvn3.csv'), 'tcvn3').text).toContain('Hà Nội');
    expect(detector.decode(fixture('enc-tcvn3.csv'), 'windows-1252').text).toContain('Hµ Néi');
    expect(() => detector.decode(Buffer.from('a'), 'no-such-encoding')).toThrow(/unknown encoding/);
  });

  it('TCVN3 and VNI tables decode every Vietnamese letter', () => {
    expect(decodeTcvn3(Buffer.from('Hµ Néi, ViÖt Nam, TiÕng ViÖt', 'latin1'))).toBe('Hà Nội, Việt Nam, Tiếng Việt');
    expect(decodeVni(Buffer.from('Haø Noäi, Vieät Nam, Tröôøng, Ñaø Naüng, coù', 'latin1'))).toBe('Hà Nội, Việt Nam, Trường, Đà Nẵng, có');
  });

  it('keeps real Windows-1252 text out of the legacy decoders', () => {
    expect(detectLegacyVietnamese(iconv.encode('Crème brûlée, garçon, élève, naïve, cœur', 'windows-1252'))).toBeNull();
  });

  it('scores garbage decodings below the right one', () => {
    expect(scoreText('Москва — русский текст').score).toBeGreaterThan(scoreText('нПУЛЧБ — ТХУУЛЙК ФЕЛУФ').score);
    expect(scoreText('Hà Nội').score).toBeGreaterThan(scoreText('Hµ Néi').score);
  });
});
