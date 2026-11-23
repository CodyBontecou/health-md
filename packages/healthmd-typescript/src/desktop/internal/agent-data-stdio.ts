import { encodeUtf8 } from "../../encoding/utf8.js";
import { AgentDataCatalogFailure } from "../../operations/agent-data-catalog.js";
import type { NativeAgentDataBacking } from "../../operations/agent-data-catalog.types.js";
import type { NativeCursorMacPort } from "../../operations/agent-data-cursor.types.js";
import type { NativeValueSha256Port } from "../../operations/agent-data-record-read.types.js";
import type { NativeAgentDataRecordsSessionPort } from "../../operations/agent-data-records-session.types.js";
import { openScheduledAgentDataSessionConformance } from "../agent-data-catalog-conformance.js";
import type { DesktopOutput } from "../json.js";
import { pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from "./mcp-frames.js";

/** One already-open, read-only store owner. Paths and selection stay native. */
export interface NativeAgentDataStdioSession {
  readonly records: NativeAgentDataRecordsSessionPort;
  readonly sha256: NativeValueSha256Port;
  readonly cursorMac: NativeCursorMacPort;
  readonly productVersion: string;
  readonly input: AsyncIterable<Uint8Array>;
  /** Rust-compatible replacement decoding; keeps a leading BOM. */
  readonly decodeUtf8Lossy: (chunk: Uint8Array) => string;
  /** Await the completed LF-terminated write before accepting another reply. */
  readonly write: (frame: Uint8Array) => Promise<void>;
  /** Retires the native owner and handles once even if admission or I/O fails. */
  readonly close: () => Promise<void>;
}

const backingByRole = {
  private_local_agent_data_sqlite_stdio: "database",
  private_local_agent_data_directory_stdio: "directory",
  private_local_agent_data_object_store_stdio: "object_store",
} as const satisfies Record<string, NativeAgentDataBacking>;

export interface NativeAgentDataStdioCapability {
  readonly role: keyof typeof backingByRole;
  /** The native owner verifies actual argv and consumes the native lease once. */
  readonly take: () => Promise<NativeAgentDataStdioSession>;
}

export async function serveBoundAgentDataStdio(
  value: unknown, output: DesktopOutput,
): Promise<0 | 1> {
  try {
    if (typeof value !== "object" || value === null || !Object.isFrozen(value)) throw Error();
    const fields = Object.getOwnPropertyDescriptors(value);
    const take: unknown = fields.take?.value;
    const role: unknown = fields.role?.value;
    if (Reflect.ownKeys(fields).length !== 2 || typeof role !== "string" || !Object.hasOwn(backingByRole, role) ||
        typeof take !== "function") throw Error();
    const backing = backingByRole[role as keyof typeof backingByRole];
    const owned: NativeAgentDataStdioSession = await Reflect.apply(take, value, []);
    try {
      const session = await openScheduledAgentDataSessionConformance(
        owned.records, owned.sha256, owned.cursorMac, owned.productVersion,
        reply => {
          const line = new Uint8Array(reply.length + 1);
          line.set(reply);
          line[reply.length] = 10;
          return owned.write(line);
        },
        async () => {},
        backing,
      );
      try {
        await pumpIncumbentAgentDataFrames(owned.input, async frame => {
          const text = trimIncumbentStdioText(owned.decodeUtf8Lossy(frame));
          if (text.length === 0) return;
          const request = encodeUtf8(text);
          if (request === undefined) throw Error();
          await session.accept(request);
        });
      } finally {
        await session.close();
      }
    } finally {
      await owned.close();
    }
    return 0;
  } catch (failure: unknown) {
    const message = failure instanceof AgentDataCatalogFailure && failure.phase === "open" ?
      failure.message : "private native Agent Data stdio unavailable";
    output.stderr.write(`healthmd: ${message}\n`);
    return 1;
  }
}
