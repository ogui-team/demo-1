/**
 * READING A BINARY SNAPSHOT OFF THE WIRE
 * =======================================
 *
 * The world's state stream is a BINARY frame: the server encodes `WORLD_DELTA` with
 * the shared codec (`packages/shared-contracts/src/snapshot/BinarySnapshotCodec.ts`)
 * whenever both sides speak the format, and that is the default. A JSON-only harness
 * therefore sees the world-delta stream as a wall of untyped buffers — which is
 * exactly what the first run of this harness did: 242 frames a second, all of them
 * filed under "BINARY", and a report that said the world delta was zero bytes.
 *
 * ONE OWNER OF THE FORMAT
 * -----------------------
 * The header layout belongs to the shared codec. So the codec is the thing that
 * DECIDES whether a buffer is a snapshot (`isBinarySnapshot`), and the tick and the
 * entity count are read from the header the codec documents.
 *
 * And because a header read is a second copy of the layout, it is CHECKED against the
 * codec's own full decode — once per client, on the first binary frame — and the
 * report says whether the two agreed. A harness that reads a tick from the wrong
 * offset would otherwise publish a plausible number that nothing observed.
 *
 * THE CHECK IS NOT FREE, SO IT IS NOT PER FRAME
 * ---------------------------------------------
 * `decodeSnapshotBinary` parses every entity. Doing that for every frame of every
 * client would put a parser in the middle of the measurement and steal CPU from the
 * server being measured — the harness would be the load. So the full decode happens
 * ONCE per client, and the per-frame path is the cheap header read.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CODEC_PATH = path.join(REPO_ROOT, 'packages', 'shared-contracts', 'dist', 'snapshot', 'BinarySnapshotCodec.js');

/**
 * The shared codec, or null when the contracts have not been built.
 *
 * @type {{isBinarySnapshot: (bytes: Uint8Array) => boolean, decodeSnapshotBinary: (bytes: Uint8Array) => object|null}|null}
 */
let codec = null;
let codecReason = null;

if (existsSync(CODEC_PATH)) {
  try {
    const module = await import(pathToFileUrl(CODEC_PATH));
    codec = {
      isBinarySnapshot: module.isBinarySnapshot,
      decodeSnapshotBinary: module.decodeSnapshotBinary,
    };
  } catch (error) {
    codec = null;
    codecReason = `the shared snapshot codec could not be loaded: ${error.message}`;
  }
} else {
  codecReason =
    'the shared contracts are not built, so the binary snapshot header cannot be read '
    + 'from the one owner of the format. Run: npm run dev:contracts';
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function pathToFileUrl(filePath) {
  const normalised = filePath.replace(/\\/g, '/');
  return `file:///${normalised.startsWith('/') ? normalised.slice(1) : normalised}`;
}

/**
 * A reader for the binary snapshot stream.
 *
 * @returns {{available: boolean, reason: string|null, read: (buffer: Uint8Array) => object|null, verify: (buffer: Uint8Array) => {agreed: boolean, differences: string[]}|null}}
 */
export function createBinarySnapshotReader() {
  if (!codec) {
    return {
      available: false,
      reason: codecReason,
      read: () => null,
      verify: () => null,
    };
  }
  return {
    available: true,
    reason: null,
    /**
     * The cheap read: the header only.
     *
     * @param {Uint8Array} buffer
     * @returns {{type: string, tick: number|null, entityCount: number|null}|null}
     */
    read(buffer) {
      if (!buffer || buffer.length < 18) return null;
      if (!codec.isBinarySnapshot(buffer)) return null;
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      return {
        type: 'WORLD_DELTA',
        tick: view.getUint32(4, true),
        entityCount: view.getUint16(12, true),
      };
    },
    /**
     * The expensive check: decode the whole frame and compare.
     *
     * @param {Uint8Array} buffer
     * @returns {{agreed: boolean, differences: string[]}|null}
     */
    verify(buffer) {
      if (!buffer || buffer.length < 18) return null;
      if (!codec.isBinarySnapshot(buffer)) return null;
      let decoded = null;
      try {
        decoded = codec.decodeSnapshotBinary(buffer);
      } catch (error) {
        return { agreed: false, differences: [`the codec could not decode the frame: ${error.message}`] };
      }
      if (!decoded) {
        return { agreed: false, differences: ['the codec declined to decode a frame it had accepted as a snapshot'] };
      }
      const header = this.read(buffer);
      const differences = [];
      if (header && decoded.tick !== undefined && header.tick !== decoded.tick) {
        differences.push(`tick: header ${header.tick}, codec ${decoded.tick}`);
      }
      const decodedEntities = Array.isArray(decoded.entities) ? decoded.entities.length : null;
      if (header && decodedEntities !== null && header.entityCount !== decodedEntities) {
        differences.push(`entity count: header ${header.entityCount}, codec ${decodedEntities}`);
      }
      return { agreed: differences.length === 0, differences };
    },
  };
}
