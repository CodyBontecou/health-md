// Private installed embedding only. Native host validates its complete fixed input
// before loading this closure; not a new public CLI or general stdin parser.
import { openAgentDataCatalogConformance } from '@healthmd/typescript-preview/desktop/agent-data-catalog-conformance';

export async function consumeNativeReadonlyCatalog(port, ownedFrames, productVersion, writeFrame) {
  // Exactly one source-observed catalog request; optional initialized notification.
  // Full-grant admission, receiver branding and callback caps are enforced natively.
  if (!Array.isArray(ownedFrames) || (ownedFrames.length !== 2 && ownedFrames.length !== 3)) {
    throw Error('Private native readonly catalog scope unavailable.');
  }
  const session = await openAgentDataCatalogConformance(port, productVersion);
  try {
    for (const frame of ownedFrames) {
      const response = await session.handle(frame);
      if (response !== undefined) {
        const line = new Uint8Array(response.length + 1);
        line.set(response);
        line[response.length] = 10;
        await writeFrame(line);
      }
    }
  } finally {
    if (session.close) await session.close();
  }
}
