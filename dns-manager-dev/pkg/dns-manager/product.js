import { watch } from 'vue';
import { bindNavigation, sectionGroup } from '../../../rancher-common-ui/client/index.mjs';
import { GROUP, pages, routeName, navigationState, SECTIONS, pageSection } from './navigation';
export function init(plugin, store) {
  const badges=bindNavigation('dns-manager',()=>navigationState.tones);
  const stopTones=watch(()=>navigationState.tones,()=>badges.update(),{deep:true});
  plugin.addUninstallHook?.(()=>{stopTones();badges.destroy();});
  const { virtualType, basicType, weightGroup, setGroupDefaultType } = plugin.DSL(store,'explorer');
  pages.forEach(([id,label],index)=>virtualType({name:`dns-manager-${id}`,label,namespaced:false,weight:id==='help'?-100:100-index,route:{name:routeName(id),params:{product:'explorer'}}}));
  virtualType({name:'dns-manager-home',label:'Overview',overview:true,namespaced:false,weight:110,route:{name:routeName('overview'),params:{product:'explorer'}}});
  basicType(['dns-manager-home',...pages.filter(([id])=>!pageSection[id]).map(([id])=>`dns-manager-${id}`)],GROUP);
  // Similar pages share a Rancher sub-group; Rancher keeps rendering and expanding the menu.
  SECTIONS.forEach((section,index)=>{const group=sectionGroup(GROUP,section);basicType(pages.filter(([id])=>pageSection[id]===section).map(([id])=>`dns-manager-${id}`),group);weightGroup(group,-index-1,true);store.commit('type-map/labelGroup',{group,label:section});});
  setGroupDefaultType(GROUP,'dns-manager-overview');weightGroup(GROUP,0.4,true);
  // Group labels are literal UI names rather than untranslated internal keys.
  store.commit('type-map/labelGroup',{group:GROUP,label:'DNS Manager'});
  watch(navigationState, state=>{
    for(const [id,label] of pages) virtualType({name:`dns-manager-${id}`,label,namespaced:false,weight:id==='help'?-100:100-pages.findIndex(p=>p[0]===id),count:['help','settings','logs','tasks'].includes(id)?undefined:state.counts[id],route:{name:routeName(id),params:{product:'explorer'}}});
    for(const [index,zone] of state.zones.entries())virtualType({name:`dns-manager-zone-${zone.id}`,label:zone.name,namespaced:false,count:zone.recordCount,weight:98-(index+1)/1000000,route:{name:routeName('zone'),params:{product:'explorer',zone:zone.id}}});
    // Zone entries follow Zones directly; no collapsible subgroup.
    basicType(state.zones.map(z=>`dns-manager-zone-${z.id}`),GROUP);
  },{deep:true,immediate:true});
}
