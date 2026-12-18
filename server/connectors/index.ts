// OWNER: Slice 0 stub. Slice B replaces the body with the real runtime and keeps the export.
import { connectorRuntimeOverride, type ConnectorRuntime } from './contract';

const EMPTY: ConnectorRuntime = {
  async toolsForUser() { return []; },
  async callTool() { return { ok: false, text: 'Not available', sources: [] }; },
};

export function getConnectorRuntime(): ConnectorRuntime { return connectorRuntimeOverride() ?? EMPTY; }
