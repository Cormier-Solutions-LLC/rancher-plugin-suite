import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'.local/manager-backend-build');
fs.mkdirSync(out,{recursive:true});
const copy=(from,to)=>{fs.mkdirSync(path.dirname(path.join(out,to)),{recursive:true});fs.cpSync(path.join(root,from),path.join(out,to),{recursive:true});};
for(const [folder,config] of [['simple-network-manager-dev','pkg/simple-network-manager/config'],['dns-manager-dev','pkg/dns-manager/snapshot-feature/config']]){
 copy(`${folder}/container/server.mjs`,`${folder}/container/server.mjs`);copy(`${folder}/${config}`,`${folder}/${config}`);
}
copy('preview-data/schedule-secrets.mjs','preview-data/schedule-secrets.mjs');
copy('preview-data/local-http.mjs','preview-data/local-http.mjs');
copy('preview-data/fresh-dns-source.mjs','preview-data/fresh-dns-source.mjs');
copy('preview-data/fresh-network-source.mjs','preview-data/fresh-network-source.mjs');
copy('live-management/network-observations.mjs','live-management/network-observations.mjs');
copy('live-management/issuer-observations.mjs','live-management/issuer-observations.mjs');
copy('live-management/issuer-profile-identity.mjs','live-management/issuer-profile-identity.mjs');
copy('live-management/dns-navigation.mjs','live-management/dns-navigation.mjs');
copy('live-management/dns-credentials.mjs','live-management/dns-credentials.mjs');
copy('live-management/rancher-recovery-session.mjs','live-management/rancher-recovery-session.mjs');
copy('live-management/snapshot-access.mjs','live-management/snapshot-access.mjs');
copy('live-management/snapshot-tasks.mjs','live-management/snapshot-tasks.mjs');
copy('live-management/dns-bridge-snapshot.mjs','live-management/dns-bridge-snapshot.mjs');
copy('live-management/rancher-dns-capture.mjs','live-management/rancher-dns-capture.mjs');
copy('live-management/rancher-dns-source-test.mjs','live-management/rancher-dns-source-test.mjs');
copy('live-management/dns-source-wire.mjs','live-management/dns-source-wire.mjs');
copy('live-management/dns-source-settings.mjs','live-management/dns-source-settings.mjs');
for(const name of ['dns-source-catalog','dns-source-transactions','dns-source-transaction-store','rancher-dns-source-session','dns-source-activation','dns-source-backup','rancher-dns-source-management','dns-source-bootstrap','dns-source-dependencies','dns-source-connection','installed-dns-source-management'])copy(`live-management/${name}.mjs`,`live-management/${name}.mjs`);
for(const name of ['cluster-signing-keys','rancher-credential-recovery','installed-dns-credential-recovery','dns-credential-recovery','dns-recovery-coordinator','dns-engine-recovery','dns-engine-api','dns-controller-credential-proof','dns-bridge-token','windows-credential-recovery','windows-recovery-channel','windows-recovery-envelope','windows-recovery-bootstrap'])copy(`live-management/${name}.mjs`,`live-management/${name}.mjs`);
copy('simple-network-manager-dev/node_modules/@zip.js/zip.js','node_modules/@zip.js/zip.js');
fs.writeFileSync(path.join(out,'Dockerfile'),`FROM node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1\nRUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack\nWORKDIR /app\nCOPY --chown=1000:1000 . /app/\nUSER 1000:1000\nCMD ["node","/app/simple-network-manager-dev/container/server.mjs"]\n`);
const image = process.env.SNAPSHOT_RUNTIME_IMAGE;
if (!image) {
 console.log('Snapshot image context prepared. Set SNAPSHOT_RUNTIME_IMAGE to the published digest to generate manifests.');
 process.exit(0);
}
if (!/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(image)) throw new Error('SNAPSHOT_RUNTIME_IMAGE must be pinned to a sha256 digest.');
const namespace='manager-system',items=[{apiVersion:'v1',kind:'Namespace',metadata:{name:namespace}}];
for(const plugin of ['network-manager','dns-manager']){
 const name=`${plugin}-snapshots`,labels={'app.kubernetes.io/name':name};
 if(plugin==='dns-manager')items.push({apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name:'dns-source-snapshot-reader',namespace:'dns-system'},rules:[{apiGroups:[''],resources:['configmaps'],resourceNames:['dns-manager-source-bindings'],verbs:['get']}]},{apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name:'dns-source-snapshot-reader',namespace:'dns-system'},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name:'dns-source-snapshot-reader'},subjects:[{kind:'ServiceAccount',name,namespace}]});
 if(plugin==='dns-manager')items.push({apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name:'dns-snapshot-navigation',namespace:'cattle-ui-plugin-system'},rules:[{apiGroups:[''],resources:['configmaps'],resourceNames:['dns-manager-state-user-jccb4'],verbs:['get']}]},{apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name:'dns-snapshot-navigation',namespace:'cattle-ui-plugin-system'},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name:'dns-snapshot-navigation'},subjects:[{kind:'ServiceAccount',name,namespace}]});
 if(plugin==='dns-manager')items.push({apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name:'dns-snapshot-credentials',namespace:'dns-system'},rules:[{apiGroups:[''],resources:['secrets'],resourceNames:['dns-manager-engine-admin','dns-windows-bridge-credential'],verbs:['get']},{apiGroups:[''],resources:['serviceaccounts'],resourceNames:['dns-windows-bridge'],verbs:['get']}]},{apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name:'dns-snapshot-credentials',namespace:'dns-system'},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name:'dns-snapshot-credentials'},subjects:[{kind:'ServiceAccount',name,namespace}]});
 if(plugin==='dns-manager')items.push(
  {apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name:'dns-snapshot-bridge-verifier',namespace:'dns-system'},rules:[{apiGroups:[''],resources:['configmaps'],resourceNames:['dns-windows-queue'],verbs:['get']}]},
  {apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name:'dns-snapshot-bridge-verifier',namespace:'dns-system'},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name:'dns-snapshot-bridge-verifier'},subjects:[{kind:'ServiceAccount',name,namespace}]},
  {apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name:'dns-snapshot-bridge-proxy',namespace},rules:[{apiGroups:[''],resources:['services/proxy'],resourceNames:['http:dns-manager-snapshots:8080','dns-manager-snapshots'],verbs:['create']}]},
  {apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name:'dns-snapshot-bridge-proxy',namespace},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name:'dns-snapshot-bridge-proxy'},subjects:[{kind:'ServiceAccount',name:'dns-windows-bridge',namespace:'dns-system'}]}
 );
 const vaultName=`${plugin}-snapshot-password-vault`;
 items.push({apiVersion:'v1',kind:'Secret',type:'Opaque',metadata:{name:vaultName,namespace}},
 {apiVersion:'v1',kind:'ServiceAccount',metadata:{name,namespace}},
 {apiVersion:'rbac.authorization.k8s.io/v1',kind:'Role',metadata:{name,namespace},rules:[{apiGroups:[''],resources:['secrets'],resourceNames:[vaultName],verbs:['get','update']}]},
 {apiVersion:'rbac.authorization.k8s.io/v1',kind:'RoleBinding',metadata:{name,namespace},roleRef:{apiGroup:'rbac.authorization.k8s.io',kind:'Role',name},subjects:[{kind:'ServiceAccount',name,namespace}]},
 {apiVersion:'apps/v1',kind:'StatefulSet',metadata:{name,namespace},spec:{replicas:1,serviceName:name,selector:{matchLabels:labels},persistentVolumeClaimRetentionPolicy:{whenDeleted:'Retain',whenScaled:'Retain'},template:{metadata:{labels},spec:{serviceAccountName:name,securityContext:{runAsUser:1000,runAsGroup:1000,fsGroup:1000,fsGroupChangePolicy:'OnRootMismatch',runAsNonRoot:true,seccompProfile:{type:'RuntimeDefault'}},containers:[{name:'snapshots',image,command:['node',`/app/${plugin==='dns-manager'?'dns-manager-dev':'simple-network-manager-dev'}/container/server.mjs`],env:[...(plugin==='dns-manager'?[{name:'DNS_RECOVERY_BOOTSTRAP_UID',value:'363856b7-e047-4e49-8087-6806a4d19409'},{name:'DNS_RECOVERY_BOOTSTRAP_SHA256',value:'ff04e65f2f1a254b681e515aeb59fbdf3a57d3e4d1fbd3a2c20d031441759a0c'},{name:'DNS_SOURCE_CATALOG_UID',value:'e2ef6e70-5783-480d-b634-18b1ac9bb7e0'},{name:'DNS_SOURCE_BINDINGS_UID',value:'e96093df-e862-44dc-a31e-e6ec4e51f695'},{name:'DNS_SOURCE_BINDINGS_SHA256',value:'7b7f302e951cd875d8dab6b49a854ca20cb66caaacf3caaebf7eba72fdad1837'},{name:'DNS_SOURCE_CONTROLLER_UID',value:'031b5d8b-3341-4bb9-b1c8-17b13d669fab'},{name:'SNAPSHOT_FRESH_DNS',value:'true'},{name:'SNAPSHOT_DNS_STATE_CONFIGMAP',value:'dns-manager-state-user-jccb4'}]:[{name:'SNAPSHOT_FRESH_NETWORK',value:'true'},{name:'SNAPSHOT_NETWORK_STATE_CONFIGMAP',value:'network-manager-state-user-jccb4'}]),{name:'SNAPSHOT_PASSWORD_VAULT',value:vaultName},{name:'HOST',value:'0.0.0.0'},{name:'PORT',value:'8080'},{name:'SNAPSHOT_DIR',value:'/snapshots'},{name:'SNAPSHOT_ALLOWED_ORIGIN',value:'https://rancher.cormierconsulting.io'},{name:'SNAPSHOT_STORAGE_LIMIT_BYTES',value:'1073741824'}],ports:[{name:'http',containerPort:8080}],resources:{requests:{cpu:'25m',memory:'128Mi'},limits:{cpu:'1',memory:'512Mi'}},securityContext:{readOnlyRootFilesystem:true,allowPrivilegeEscalation:false,capabilities:{drop:['ALL']}},readinessProbe:{httpGet:{path:'/healthz',port:'http'},periodSeconds:10},livenessProbe:{httpGet:{path:'/healthz',port:'http'},periodSeconds:30,failureThreshold:5},volumeMounts:[{name:'data',mountPath:'/snapshots'},...(plugin==='dns-manager'?[{name:'engine-ca',mountPath:'/run/dns-engine-ca',readOnly:true}]:[])]}],...(plugin==='dns-manager'?{volumes:[{name:'engine-ca',configMap:{name:'dns-engine-client-ca',items:[{key:'ca.crt',path:'ca.crt'}]}}]}:{})}},volumeClaimTemplates:[{metadata:{name:'data'},spec:{accessModes:['ReadWriteOnce'],storageClassName:'longhorn',resources:{requests:{storage:'5Gi'}}}}]}},
 {apiVersion:'v1',kind:'Service',metadata:{name,namespace},spec:{selector:labels,ports:[{name:'http',port:8080,targetPort:'http'}]}},
 {apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name,namespace},spec:{podSelector:{matchLabels:labels},policyTypes:['Ingress'],ingress:[{from:[{namespaceSelector:{matchLabels:{'kubernetes.io/metadata.name':'cattle-system'}},podSelector:{matchLabels:{app:'rancher'}}},...['10.99.15.11','10.99.15.12','10.99.15.13','10.77.0.0','10.77.1.0','10.77.3.0'].map(ip=>({ipBlock:{cidr:`${ip}/32`}}))],ports:[{protocol:'TCP',port:8080}]}]}}
 );
}
fs.mkdirSync(path.join(root,'.local/manager-installation'),{recursive:true});
fs.writeFileSync(path.join(root,'.local/manager-installation/snapshot-runtime.json'),JSON.stringify({apiVersion:'v1',kind:'List',items},null,2));
console.log('Snapshot image context and runtime prepared.');
