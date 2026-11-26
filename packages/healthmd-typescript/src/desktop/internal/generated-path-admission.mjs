import {
  admitGeneratedFilePath, generatedFilePathKeysConflict,
} from '../../operations/internal/generated-file-path.js';

const maximumDeclarations = 4096;
const pageSize = 32;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function declaration(row) {
  if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' ||
      !uuid.test(row[0]) || typeof row[1] !== 'string') {
    throw Error('invalid native path declaration');
  }
  return row;
}

/** Compare an admitted native path inventory with one proposed declaration. */
export async function compareGeneratedPathAdmission(input, receive) {
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 2 || !Number.isSafeInteger(input.retainedCount) ||
      input.retainedCount < 0 || input.retainedCount > maximumDeclarations) {
    throw Error('invalid native path inventory');
  }
  const [candidateId, candidatePath] = declaration(input.candidate);
  const candidateKey = admitGeneratedFilePath(candidatePath);
  const ids = new Set();
  let allowed = candidateKey !== undefined;
  for (let offset = 0; offset < input.retainedCount; offset += pageSize) {
    const frame = await receive();
    if (Object.keys(frame).length !== 1 || !Array.isArray(frame.paths) ||
        frame.paths.length !== Math.min(pageSize, input.retainedCount - offset)) {
      throw Error('invalid native path page');
    }
    for (const row of frame.paths) {
      const [id, path] = declaration(row);
      const key = admitGeneratedFilePath(path);
      if (key === undefined || ids.has(id)) throw Error('invalid retained path declaration');
      ids.add(id);
      if (id === candidateId ? path !== candidatePath :
        candidateKey !== undefined && generatedFilePathKeysConflict(candidateKey, key)) {
        allowed = false;
      }
    }
  }
  return { admitted: allowed && (ids.has(candidateId) || ids.size < maximumDeclarations) };
}
