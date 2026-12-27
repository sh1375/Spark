// Keep each connection's stable database ID: routing and reports depend on it.
export type SmsConnection = { provider_type: string; provider_name?: string | null };
export function smsVendor(connection: SmsConnection) {
  if (connection.provider_type === 'rahyab' || connection.provider_type === 'rahyab_rest')
    return { key: 'rahyab', label: 'رهیاب رایان' };
  const name = connection.provider_name?.trim().toLowerCase();
  if (connection.provider_type === 'rest' && (!name || name === 'sms.ir'))
    return { key: 'sms.ir', label: 'SMS.ir' };
  return { key: name || connection.provider_type, label: connection.provider_name || connection.provider_type };
}
export function smsMethod(connection: SmsConnection) {
  return connection.provider_type === 'rahyab' ? 'SOAP' : connection.provider_type === 'rahyab_rest' || connection.provider_type === 'rest' ? 'REST API' : connection.provider_type;
}
export function groupSmsConnections<T extends SmsConnection>(connections: readonly T[]) {
  const groups = new Map<string,{key:string;label:string;connections:T[]}>();
  for (const connection of connections) {
    const vendor = smsVendor(connection);
    const group = groups.get(vendor.key) || {...vendor, connections: []};
    group.connections.push(connection);
    groups.set(vendor.key, group);
  }
  return [...groups.values()];
}
