// OWNER: Slice B (connectors server). Entry point for the chat tool loop: the test override
// when one is set, else the real runtime over the user's connections.
import { connectorRuntimeOverride, type ConnectorRuntime } from './contract';
import { realRuntime } from './runtime';

export function getConnectorRuntime(): ConnectorRuntime { return connectorRuntimeOverride() ?? realRuntime; }
