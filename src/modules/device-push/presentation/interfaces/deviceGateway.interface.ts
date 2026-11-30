export interface DeviceGatewaySettings {
  helloTimeoutMs: number;
  heartbeatSec: number;
  /** ADMIN_TOKEN: `/ws/admin` is refused when unset (fail-closed). */
  adminToken?: string;
}
