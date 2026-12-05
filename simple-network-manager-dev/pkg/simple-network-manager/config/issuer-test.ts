// Config › TLS Issuer Profiles › Test Connection. cert-manager registers the saved issuer's
// ACME account with the ACME server and records the outcome on the issuer's Ready condition,
// so reading that status is a real check of the saved values. Secret values are never read.
export interface IssuerTestResult { ok: boolean; message: string }
export function issuerTestPath(cluster: string, kind: string, name: string, namespace = '') {
  const base = `/k8s/clusters/${encodeURIComponent(cluster)}/apis/cert-manager.io/v1`;
  return kind === 'Issuer' ? `${base}/namespaces/${encodeURIComponent(namespace)}/issuers/${encodeURIComponent(name)}` : `${base}/clusterissuers/${encodeURIComponent(name)}`;
}
export function issuerTestResult(resource: any): IssuerTestResult {
  const ready = (resource?.status?.conditions || []).find((condition: any) => condition?.type === 'Ready');
  const server = resource?.spec?.acme?.server ? ` with ${new URL(resource.spec.acme.server).host}` : '';
  if (ready?.status === 'True') return { ok: true, message: `Connected: the ACME account is registered${server}.` };
  const reason = [ready?.reason, ready?.message].filter(Boolean).join(': ');
  return { ok: false, message: ready ? `Not connected${server}. ${reason || 'cert-manager reports the issuer is not ready.'}` : 'cert-manager has not reported a Ready condition for this issuer yet.' };
}
export async function testIssuerConnection(cluster: string, kind: string, name: string, namespace = '', request: typeof fetch = fetch): Promise<IssuerTestResult> {
  const response = await request(issuerTestPath(cluster, kind, name, namespace), { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
  if (response.status === 404) return { ok: false, message: 'The saved issuer was not found in the cluster. Apply it from Pending Rollouts, then test again.' };
  if (response.status === 401 || response.status === 403) return { ok: false, message: 'Your Rancher permissions do not allow reading this issuer.' };
  if (!response.ok) return { ok: false, message: `The cluster returned HTTP ${response.status}.` };
  return issuerTestResult(await response.json());
}
