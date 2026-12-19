(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  let status=null, working=false, checking=false, mode='register', prompted=false;
  let hasGroup=false, serverName='', hostingGroups=[], selectedServerId=null, selectedGroupPin=null;
  const groupChecks=new Map();
  let groupCheckInFlight=false, groupCheckAt=0;
  let presence={supported:false,online:new Set()};
  let listsLoaded=false, alertsPrimed=false, lastAlertCount=null;
  const alertSeen=new Set();
  const validGroup=g=>g&&validPin(g.fingerprint)&&validText(g.name)&&typeof g.pending==='boolean'&&typeof g.localAuthority==='boolean'&&(g.closed===undefined||typeof g.closed==='boolean')&&(g.pending?g.serverId===null&&g.serverName===null:validText(g.serverId)&&validText(g.serverName));
  const validMember=m=>m&&validText(m.name)&&typeof m.you==='boolean'&&typeof m.owner==='boolean';
  const validGroupCheck=g=>g&&validPin(g.fingerprint)&&typeof g.closed==='boolean'&&typeof g.reachable==='boolean'&&Array.isArray(g.members);
  const isGroupClosed=g=>Boolean(groupChecks.get(g.fingerprint)?.closed??g.closed);
  const openGroups=()=>hostingGroups.filter(g=>!isGroupClosed(g));
  const normName=value=>String(value??'').replace(/^@/,'').trim().toLowerCase();
  const observedMembersByGroup=new Map();
  function isMemberOfGroup(fingerprint,username){
    if(!validPin(fingerprint))return false;
    const check=groupChecks.get(fingerprint);
    if(!check||check.closed||!Array.isArray(check.members))return false;
    const target=normName(username);
    if(!target)return false;
    return check.members.some(m=>!m.you&&normName(m.name)===target);
  }
  function pruneGuideInvitesForMembership(fingerprint,members){
    if(!validPin(fingerprint)||!Array.isArray(members))return;
    const currentSet=new Set(members.filter(m=>!m.you).map(m=>normName(m.name)).filter(Boolean));
    const prevSet=observedMembersByGroup.get(fingerprint);
    const toClear=new Set(currentSet);
    if(prevSet){for(const old of prevSet)if(!currentSet.has(old))toClear.add(old);}
    observedMembersByGroup.set(fingerprint,currentSet);
    if(!toClear.size)return;
    try{
      const existing=inviteRows();
      const filtered=existing.filter(row=>!(row.fingerprint===fingerprint&&toClear.has(normName(row.username))));
      if(filtered.length!==existing.length)localStorage.setItem(guideStorage,JSON.stringify(filtered.slice(-200)));
    }catch{/* ignore storage errors */}
  }
  function dedupeGroups(list){
    const byPin=new Map();
    for(const g of Array.isArray(list)?list:[]){
      if(!validGroup(g))continue;
      const closed=Boolean(g.closed),prev=byPin.get(g.fingerprint);
      if(!prev){byPin.set(g.fingerprint,{...g,closed});continue;}
      const best=prev.pending&&!g.pending?g:prev;
      byPin.set(g.fingerprint,{...best,localAuthority:prev.localAuthority||g.localAuthority,closed:prev.closed||closed});
    }
    return [...byPin.values()];
  }
  async function readGroups(current){
    const groups=await window.seedhost.call('listHostingGroups');
    if(!current())return;
    const prevPins=hostingGroups.map(g=>g.fingerprint).join(',');
    hostingGroups=dedupeGroups(groups);
    const livePins=new Set(hostingGroups.map(g=>g.fingerprint));
    for(const pin of [...groupChecks.keys()])if(!livePins.has(pin))groupChecks.delete(pin);
    renderGroups();
    if(!$('friends-panel').hidden&&hostingGroups.length&&(hostingGroups.some(g=>!groupChecks.has(g.fingerprint))||hostingGroups.map(g=>g.fingerprint).join(',')!==prevPins||Date.now()-groupCheckAt>30000))void checkGroups();
  }
  async function checkGroups(force=false){
    if(!status?.signedIn||groupCheckInFlight)return;
    if(!force&&!hostingGroups.length)return;
    const generation=context;groupCheckInFlight=true;
    try{
      const checked=await window.seedhost.call('checkHostingGroups');
      if(generation!==context||!Array.isArray(checked))return;
      for(const entry of checked){
        if(!validGroupCheck(entry))continue;
        const validMembers=entry.members.filter(validMember);
        groupChecks.set(entry.fingerprint,{closed:entry.closed,reachable:entry.reachable,members:validMembers});
        const existing=hostingGroups.find(g=>g.fingerprint===entry.fingerprint);
        if(existing)existing.closed=entry.closed;
        if(!entry.closed&&entry.reachable)pruneGuideInvitesForMembership(entry.fingerprint,validMembers);
      }
      groupCheckAt=Date.now();
      renderGroups();
      renderFriendLists();
      renderGuideGroup();
    }catch{/* Best-effort group status check: local group list stays intact. */}
    finally{groupCheckInFlight=false;}
  }
  async function readPresence(current){
    let reply=null;
    try{reply=await window.seedhost.call('accountFriendPresence');}catch{reply=null;}
    if(!current())return;
    if(reply&&reply.supported===true&&Array.isArray(reply.online)){
      presence={supported:true,online:new Set(reply.online.filter(validUsername).map(n=>n.toLowerCase()))};
    }else{
      presence={supported:false,online:new Set()};
    }
  }
  function closeAllMenus(except=null){
    for(const menu of document.querySelectorAll('#friends-panel details.card-menu[open]'))if(menu!==except)menu.open=false;
  }
  function makeMenu(label,buildItems){
    const menu=element('details','card-menu');
    const summary=element('summary','');summary.setAttribute('aria-label',label);summary.title=label;
    summary.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-more"/></svg>';
    const list=element('div','card-menu-list');
    list.append(...buildItems(menu));
    menu.append(summary,list);
    menu.addEventListener('toggle',()=>{if(menu.open)closeAllMenus(menu);});
    return menu;
  }
  function presenceNode(online,withText){
    const span=element('span','presence');span.dataset.online=String(Boolean(online));
    const dot=element('span','presence-dot');dot.setAttribute('aria-hidden','true');
    span.append(dot);
    if(withText)span.append(document.createTextNode(online?'Online':'Offline'));
    else span.title=online?'Online':'Offline';
    return span;
  }
  function showGroupConfirm(box,g,kind){
    const text=kind==='disband'
      ?`Disband “${g.name}”? Everyone else will be removed from this hosting group; their copies and backups will be deleted after the latest world reaches this PC.`
      :`Leave “${g.name}”? You’ll stop sharing hosting with this group.`;
    const cancel=element('button','button button-small','Cancel');cancel.type='button';
    const confirmBtn=element('button','button button-small button-danger',kind==='disband'?'Disband group':'Leave group');confirmBtn.type='button';
    cancel.addEventListener('click',()=>{box.replaceChildren();box.hidden=true;});
    confirmBtn.addEventListener('click',()=>{
      if(confirmBtn.disabled)return;
      box.replaceChildren();box.hidden=true;
      if(kind==='disband')void disbandGroupFromFriends(g);
      else void leaveGroupFromFriends(g);
    });
    box.replaceChildren(element('p','',text),cancel,confirmBtn);
    box.hidden=false;
    cancel.focus();
  }
  let renderedGroupsKey=null;
  function renderGroups(){
    const signedIn=Boolean(status?.signedIn),groups=signedIn?hostingGroups:[];
    // Ordinary state polls must not replace cards, restart entry effects, or steal focus.
    // Keyed per group: changing one group leaves sibling group cards, menus and confirm prompts intact.
    const entries=groups.map(g=>{
      const check=groupChecks.get(g.fingerprint)??null;
      const closed=isGroupClosed(g);
      const members=closed?[]:(check?.members??[]).map(m=>[m.name,m.you,m.owner]);
      const sig=JSON.stringify([g.fingerprint,g.name,g.serverId,g.serverName,g.pending,g.localAuthority,closed,check?check.reachable:null,members,presence.supported]);
      return {key:g.fingerprint,sig,build:()=>{
        const li=element('li','account-request group-card');
        li.dataset.hostingGroup=g.fingerprint;
        li.dataset.groupState=closed?'closed':g.pending?'pending':'ready';
        const head=element('div','group-card-head');
        const title=!closed&&g.pending&&g.localAuthority?'Your group — no world yet':g.name;
        const tile=element('span','group-tile');tile.setAttribute('aria-hidden','true');
        tile.innerHTML='<svg class="icon"><use href="#i-users"/></svg>';
        head.append(tile,element('p','group-name',title),element('span','group-pill',closed?'Closed':g.localAuthority?'Your group':'Joined'));
        li.append(head);
        const unreachable=!closed&&Boolean(check)&&!check.reachable;
        const summaryText=closed
          ?'The owner closed this group, or removed this PC from it.'
          :g.pending
            ?(g.localAuthority?(unreachable?'Created on this PC · Choose or create a world for it.':'Created on this PC · Choose or create a world for it, then press Start server to host.'):unreachable?'World not on this PC yet.':'World not on this PC yet · Press Start server to sync the latest world and host it.')
            :`World: ${g.serverName} · ${g.localAuthority?'Created on this PC':'Joined group'}`;
        li.append(element('p','field-help group-summary',summaryText));
        if(!closed&&check&&!check.reachable){
          li.append(element('p','group-note','Can’t reach this group right now. Ask the owner to keep Seed Hosting open.'));
        }
        if(!closed&&check&&check.members.length){
          const ul=element('ul','group-members');ul.setAttribute('aria-label','Group members');
          for(const m of check.members){
            const item=element('li','group-member');
            const avatar=element('span','profile-avatar');avatar.setAttribute('aria-hidden','true');
            withLook(avatar,m.you&&status?.username?status.username:m.name);
            const name=element('span','group-member-name',m.you?`${m.name} (you)`:m.name);
            item.append(avatar,name);
            if(m.owner)item.append(element('span','group-member-role','Owner'));
            if(presence.supported){
              const handle=m.name.replace(/^@/,'').toLowerCase();
              const online=Boolean(m.you)||presence.online.has(handle);
              const dot=presenceNode(online,false);
              dot.dataset.presenceMember=handle;
              if(m.you)dot.dataset.presenceSelf='true';
              item.append(dot);
            }
            ul.append(item);
          }
          li.append(ul);
        }
        const actions=element('div','group-actions');
        if(closed){
          const remove=element('button','button button-small','Remove from list');remove.type='button';remove.dataset.groupRemove=g.fingerprint;remove.disabled=working;
          remove.addEventListener('click',()=>{if(!remove.disabled)void removeClosedGroup(g);});
          actions.append(remove);
          li.append(actions);
        }else if(g.pending&&check&&!check.reachable){
          // Start needs the group's always-on PC; while it can't be reached, offer a fresh check instead of a Start that
          // would only fail (and look like a second group to start).
          const again=element('button','button button-small','Check again');again.type='button';again.dataset.groupRecheck=g.fingerprint;again.disabled=working;
          again.addEventListener('click',()=>{if(!again.disabled)void checkGroups(true);});
          actions.append(again);
          const confirmBox=element('div','group-confirm');confirmBox.hidden=true;
          const menu=makeMenu(`More options for ${g.name}`,m=>{
            const leave=element('button','is-danger','Leave group…');leave.type='button';leave.dataset.groupLeave=g.fingerprint;leave.disabled=working;
            leave.addEventListener('click',()=>{m.open=false;if(!leave.disabled)showGroupConfirm(confirmBox,g,'leave');});
            return [leave];
          });
          actions.append(menu);
          li.append(actions,confirmBox);
        }else{
          const primary=element('button',g.pending?'button button-primary button-small':'button button-small',g.pending?'Start server':'Open');
          primary.type='button';primary.disabled=working;
          primary.addEventListener('click',()=>{if(!primary.disabled)window.dispatchEvent(new CustomEvent('seedhost-group-action',{detail:{fingerprint:g.fingerprint,serverId:g.serverId,pending:g.pending}}));});
          actions.append(primary);
          const confirmBox=element('div','group-confirm');confirmBox.hidden=true;
          const menuItems=menu=>{
            const items=[];
            if(!g.pending&&g.serverId){
              const overview=element('button','','Open server overview');overview.type='button';overview.disabled=working;
              overview.addEventListener('click',()=>{menu.open=false;if(!overview.disabled)window.dispatchEvent(new CustomEvent('seedhost-group-action',{detail:{fingerprint:g.fingerprint,serverId:g.serverId,pending:false,openPage:'operate'}}));});
              items.push(overview);
            }
            const shareLink=element('button','','Copy group invite link');shareLink.type='button';shareLink.dataset.groupShareLink=g.fingerprint;shareLink.disabled=working;
            shareLink.addEventListener('click',()=>{menu.open=false;if(!shareLink.disabled)void copyInstallLink(null,'hosting-group-feedback',true,{fingerprint:g.fingerprint,serverId:g.serverId??null,name:g.name});});
            items.push(shareLink);
            if(g.localAuthority){
              const routeButton=element('button','','Group settings…');routeButton.type='button';routeButton.dataset.controlRoute=g.fingerprint;routeButton.disabled=working;
              routeButton.addEventListener('click',()=>{menu.open=false;if(!routeButton.disabled)void openControlRoute(g.fingerprint);});
              items.push(routeButton);
              if(!g.pending&&g.serverId){
                const disband=element('button','is-danger','Disband group…');disband.type='button';disband.dataset.groupDisband=g.fingerprint;disband.disabled=working;
                disband.addEventListener('click',()=>{menu.open=false;if(!disband.disabled)showGroupConfirm(confirmBox,g,'disband');});
                items.push(disband);
              }
            }else{
              const leave=element('button','is-danger','Leave group…');leave.type='button';leave.dataset.groupLeave=g.fingerprint;leave.disabled=working;
              leave.addEventListener('click',()=>{menu.open=false;if(!leave.disabled)showGroupConfirm(confirmBox,g,'leave');});
              items.push(leave);
            }
            return items;
          };
          const menu=makeMenu(`More options for ${g.name}`,menuItems);
          if(menu.querySelector('.card-menu-list').childElementCount)actions.append(menu);
          li.append(actions,confirmBox);
        }
        return li;
      }};
    });
    const emptyText=signedIn?'No hosting groups yet. Press New group to make one from a world, or accept an invitation above.':'Sign in to see your hosting groups.';
    reconcileKeyed($('hosting-group-list'),entries,emptyText);
    if(presence.supported){
      for(const dot of $('hosting-group-list').querySelectorAll('[data-presence-member]')){
        const online=dot.dataset.presenceSelf==='true'||presence.online.has(dot.dataset.presenceMember||'');
        const next=String(online),title=online?'Online':'Offline';
        if(dot.dataset.online!==next)dot.dataset.online=next;
        if(dot.title!==title)dot.title=title;
      }
    }
    for(const button of $('hosting-group-list').querySelectorAll('button'))if(button.disabled!==working)button.disabled=working;
    $('hosting-groups-card').dataset.hasGroups=String(entries.length>0);
    renderedGroupsKey=JSON.stringify([signedIn,entries.map(e=>e.sig)]);
  }
  // context bumps whenever the signed-in identity/context changes; opToken makes the newest async operation win.
  let context=0, opToken=0, worldContext=0, worldKey=null;
  let routePin=null,routeGeneration=0,routeLoading=false,routeRemote=false;
  function routeControls(){
    const localBlocked=working||routeLoading||routeRemote;
    for(const id of ['hosting-route-host','hosting-route-port','hosting-route-save'])$(id).disabled=localBlocked;
    $('hosting-route-close').disabled=working||routeLoading;
    $('hosting-members-invite').disabled=localBlocked||!validPin(routePin);
    $('hosting-members-reset').disabled=working||routeLoading||!validPin(routePin);
    for(const chip of $('hosting-route-suggestions').querySelectorAll('button'))chip.disabled=localBlocked;
  }
  function clearControlRoute(){
    routeGeneration++;routePin=null;routeLoading=false;routeRemote=false;
    $('hosting-route-host').value='';$('hosting-route-port').value='';$('hosting-route-feedback').textContent='';
    $('hosting-members-invite-feedback').textContent='';$('hosting-members-invite').checked=false;
    $('hosting-members-reset-feedback').textContent='';$('hosting-members-reset').checked=false;
    $('hosting-route-suggestions').replaceChildren();routeControls();
  }
  // Labeled one-click routes: Tailscale reaches tailnet friends anywhere; LAN only works on the same home network.
  function renderRouteSuggestions(reply){
    const labels={tailscale:'Tailscale',lan:'Same network'};
    const chips=(Array.isArray(reply?.suggestions)?reply.suggestions:[]).filter(r=>labels[r?.kind]&&validText(r.host)&&validPort(r.port)).map(r=>{
      const chip=element('button','route-chip');chip.type='button';chip.dataset.routeHost=r.host;chip.dataset.routePort=String(r.port);
      chip.append(element('span','route-chip-kind',labels[r.kind]),element('code','',`${r.host}:${r.port}`));
      if(reply.advertised?.host===r.host&&reply.advertised?.port===r.port)chip.setAttribute('aria-pressed','true');
      chip.addEventListener('click',()=>{if(chip.disabled)return;$('hosting-route-host').value=r.host;$('hosting-route-port').value=String(r.port);$('hosting-route-host').focus();});
      return chip;});
    $('hosting-route-suggestions').replaceChildren(...chips);$('hosting-route-suggestions').hidden=!chips.length;
  }
  const validControlRoute=(reply,pin)=>reply&&reply.fingerprint===pin&&reply.reachability==='unverified'&&validText(reply.advertised?.host)&&validPort(reply.advertised?.port);
  async function openControlRoute(pin){
    if(working||!validPin(pin))return;
    clearControlRoute();routePin=pin;routeLoading=true;routeControls();
    const generation=routeGeneration,account=context,current=()=>generation===routeGeneration&&account===context&&$('hosting-route-dialog').open;
    $('hosting-route-listener').textContent='Reading this group’s settings…';$('hosting-route-dialog').showModal();
    try{const reply=await window.seedhost.call('getHostingControlRoute',{fingerprint:pin});if(!current())return;
      if(reply?.remoteAuthority===true&&reply.fingerprint===pin){
        routeRemote=true;
        $('hosting-members-reset').checked=reply.membersCanResetWorld===true;
        $('hosting-members-invite-feedback').textContent='Managed on the PC that keeps this group online.';
        $('hosting-route-listener').textContent='Invitation address is managed on the PC that keeps this group online.';
        return;
      }
      if(!validControlRoute(reply,pin))throw new Error('This group’s invitation address could not be confirmed.');
      $('hosting-route-host').value=reply.advertised.host;$('hosting-route-port').value=String(reply.advertised.port);
      $('hosting-members-invite').checked=reply.memberInvites===true;
      $('hosting-members-reset').checked=reply.membersCanResetWorld===true;
      renderRouteSuggestions(reply);
      const relayed=reply.directory?.state==='online'?' Friends on any network can reach it through the Seed Hosting directory right now.':reply.directory?.state==='unsupported'?' The Seed Hosting directory can’t pass group connections along yet, so only friends on your network or VPN can join.':reply.directory?' Connecting to the Seed Hosting directory so friends on other networks can join…':'';
      $('hosting-route-listener').textContent=(reply.listener&&validText(reply.listener.host)&&validPort(reply.listener.port)?`This PC answers invitations at ${reply.listener.host}:${reply.listener.port}.`:'This group isn’t answering invitations on this PC right now.')+relayed;
    }catch(error){if(current())$('hosting-route-feedback').textContent=message(error);}finally{if(current()){routeLoading=false;routeControls();}}
  }
  $('hosting-members-reset').addEventListener('change',()=>{
    const toggle=$('hosting-members-reset');if(toggle.disabled||!validPin(routePin))return;
    const fingerprint=routePin,enabled=toggle.checked,generation=routeGeneration;toggle.disabled=true;
    $('hosting-members-reset-feedback').textContent=enabled?'Allowing members to reset the world…':'Limiting world resets to the owner…';
    void window.seedhost.call('setGroupMembersCanReset',{fingerprint,enabled}).then(reply=>{
      if(generation!==routeGeneration)return;
      if(reply?.membersCanResetWorld!==enabled)throw new Error('The setting could not be confirmed. Reopen Group settings to check.');
      $('hosting-members-reset-feedback').textContent=enabled?'Members can now reset the world (a backup is always saved first).':'Only you can reset the world now.';
      window.dispatchEvent(new Event('seedhost-group-settings-changed'));
    }).catch(error=>{if(generation!==routeGeneration)return;toggle.checked=!enabled;$('hosting-members-reset-feedback').textContent=message(error);})
      .finally(()=>{if(generation===routeGeneration)routeControls();});
  });
  $('hosting-members-invite').addEventListener('change',()=>{
    const toggle=$('hosting-members-invite');if(toggle.disabled||!validPin(routePin))return;
    const fingerprint=routePin,enabled=toggle.checked,generation=routeGeneration;toggle.disabled=true;
    $('hosting-members-invite-feedback').textContent=enabled?'Letting members invite…':'Turning member invitations off…';
    void window.seedhost.call('setGroupMemberInvites',{fingerprint,enabled}).then(reply=>{
      if(generation!==routeGeneration)return;
      if(reply?.memberInvites!==enabled)throw new Error('The setting could not be confirmed. Reopen Group settings to check.');
      $('hosting-members-invite-feedback').textContent=enabled?'Members can now invite people to this group.':'Only you can invite people now. Members’ open invitations were revoked.';
    }).catch(error=>{if(generation!==routeGeneration)return;toggle.checked=!enabled;$('hosting-members-invite-feedback').textContent=message(error);})
      .finally(()=>{if(generation===routeGeneration)routeControls();});
  });
  $('hosting-route-close').addEventListener('click',()=>{if(!working&&!routeLoading)$('hosting-route-dialog').close();});
  $('hosting-route-dialog').addEventListener('cancel',event=>{if(working||routeLoading)event.preventDefault();});
  $('hosting-route-dialog').addEventListener('close',clearControlRoute);
  $('hosting-route-form').addEventListener('submit',event=>{
    event.preventDefault();if(working||routeLoading||!$('hosting-route-form').reportValidity()||!validPin(routePin))return;
    const fingerprint=routePin,host=$('hosting-route-host').value.trim(),port=Number($('hosting-route-port').value),generation=routeGeneration;
    if(!validText(host)||!validPort(port)){$('hosting-route-feedback').textContent='Enter an address and a whole-number port from 1 to 65535.';return;}
    void withOp('hosting-route-feedback',async current=>{
      const result=await window.seedhost.call('setHostingControlRoute',{fingerprint,host,port});if(!current()||generation!==routeGeneration)return;
      if(result===null){$('hosting-route-feedback').textContent='Cancelled. The invitation address is unchanged.';return;}
      const readback=await window.seedhost.call('getHostingControlRoute',{fingerprint});if(!current()||generation!==routeGeneration)return;
      if(!validControlRoute(readback,fingerprint)||readback.advertised.host!==host||readback.advertised.port!==port)throw new Error('The new address could not be confirmed. Close Group settings and open it again before retrying.');
      $('hosting-route-feedback').textContent='Saved. New invitations use this address; earlier ones keep the old one. It is still unverified: Seed Hosting can’t test it from here, so send a friend a new invitation to check it works.';
    });
  });
  function syncWorld(state){
    const key=JSON.stringify([state?.server?.id??null,state?.relay??null,state?.peers??[],state?.deviceId??null]);
    if(key!==worldKey){worldKey=key;worldContext++;$('hosting-friend-feedback').textContent='';delete $('hosting-friend-feedback').dataset.tone;}
    selectedServerId=state?.server?.id??null;selectedGroupPin=state?.relay?.fingerprint??null;
    hasGroup=Boolean(selectedServerId&&validPin(selectedGroupPin));serverName=validText(state?.server?.name)?state.server.name:'';
    worlds=Array.isArray(state?.servers)?state.servers.filter(s=>validText(s?.id)&&validText(s?.name)).map(s=>({id:s.id,name:s.name,grouped:Boolean(s.group)||(s.id===selectedServerId&&hasGroup)})):worlds;
  }
  // Friends → New group: a group is made from a world, on that world's Sharing → Group page. The menu lists the
  // worlds on this PC that are not in a group yet; picking one opens its page (the app selects the world first).
  let worlds=[];
  function closeNewGroupMenu(focus=false){const menu=$('friends-new-group-menu');if(menu.hidden)return;menu.hidden=true;$('friends-new-group').setAttribute('aria-expanded','false');if(focus)$('friends-new-group').focus();}
  function openNewGroupMenu(){
    const menu=$('friends-new-group-menu'),free=worlds.filter(w=>!w.grouped);
    const items=free.map(w=>{const b=element('button','',w.name);b.type='button';b.setAttribute('role','menuitem');b.dataset.newGroupWorld=w.id;
      b.addEventListener('click',()=>{closeNewGroupMenu();window.dispatchEvent(new CustomEvent('seedhost-open-world',{detail:{serverId:w.id,page:'peers'}}));});return b;});
    menu.replaceChildren(...(items.length?[element('p','new-group-menu-title','Make a group from…'),...items]:[element('p','',worlds.length?'Every world on this PC is already in a group. Create a new world first.':'Create or import a world first; a group is made from a world.')]));
    menu.hidden=false;$('friends-new-group').setAttribute('aria-expanded','true');
    (menu.querySelector('button')??$('friends-new-group')).focus();
  }
  $('friends-new-group').addEventListener('click',event=>{event.stopPropagation();if($('friends-new-group-menu').hidden)openNewGroupMenu();else closeNewGroupMenu();});
  $('friends-new-group-menu').addEventListener('keydown',event=>{
    const items=[...$('friends-new-group-menu').querySelectorAll('button')],at=items.indexOf(document.activeElement);
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeNewGroupMenu(true);}
    else if((event.key==='ArrowDown'||event.key==='ArrowUp')&&items.length){event.preventDefault();items[(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();}
  });
  document.addEventListener('click',event=>{if(!event.target?.closest?.('.new-group'))closeNewGroupMenu();});
  window.addEventListener('seedhost-state-read',event=>{syncWorld(event.detail);renderHostingLists();render();});
  let friendRequests=[], friends=[], hostingRequests=[], friendSeamAvailable=true;
  function applyStatus(next){
    const identity=s=>JSON.stringify([Boolean(s?.signedIn),s?.username??null,s?.directoryFingerprint??null]);
    if(!status||identity(status)!==identity(next)){
      context++;friendRequests=[];friends=[];hostingRequests=[];hostingGroups=[];
      groupChecks.clear();groupCheckAt=0;presence={supported:false,online:new Set()};
      listsLoaded=false;alertsPrimed=false;alertSeen.clear();
      if($('hosting-route-dialog').open)$('hosting-route-dialog').close();clearControlRoute();
      for(const id of ['account-friends-feedback','hosting-request-feedback','hosting-group-feedback','hosting-friend-feedback','setup-friend-feedback'])$(id).textContent='';
    }
    status=next;window.seedNotifications?.setAccount(status);window.seedProfiles?.setAccount(status);
  }
  const friendSeamNotice='Friend features need the account-service update; this build does not include them yet.';
  const changed=()=>window.dispatchEvent(new Event('seedhost-account-changed'));
  const message=e=>String(e?.message||e).replace(/^Error invoking remote method '[^']+': Error: /,'');
  const validUsername=value=>typeof value==='string'&&/^[A-Za-z0-9_]{3,24}$/.test(value);
  const validText=value=>typeof value==='string'&&value.trim().length>0;
  const validPin=pin=>typeof pin==='string'&&/^[a-f0-9]{64}$/.test(pin);
  const validPort=port=>Number.isInteger(port)&&port>=1&&port<=65535;
  const validFriendRequest=r=>Boolean(r)&&validText(r.id)&&validUsername(r.from);
  const validFriend=f=>Boolean(f)&&validUsername(f.username);
  const profilePasswords = ['profile-current-password','profile-new-password','profile-confirm-password'];
  function clearProfilePasswords(){for(const id of profilePasswords)$(id).value='';}
  const element=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const friendEmpty=text=>element('li','field-help',text);
  // Everyone's photo and colour (or initial) next to their name; repainted in place when profiles load.
  const withLook=(node,username)=>window.seedProfiles?window.seedProfiles.paint(node,username):node;
  const friendWhen=since=>typeof since==='number'&&Number.isFinite(since)?`Friends since ${new Date(since).toLocaleDateString()}`:'';
  // Lists are rebuilt only when what they show changes. State polls arrive every 1-5 s; rebuilding on each one
  // restarted the cards' entry animation (flicker) and swapped buttons out from under a person's click, so an
  // invitation could be seen but not accepted. Busy/enabled state is applied to the existing buttons by render().
  const renderedLists=new Map();
  function renderList(listId,key,build){
    const list=$(listId);
    if(renderedLists.get(listId)===key&&list.childElementCount)return false;
    renderedLists.set(listId,key);list.replaceChildren(...build());return true;
  }
  // Keyed reconciliation: unchanged items keep their exact DOM node (preserving open menus, focus, and avoiding
  // re-playing entry animations); only added, removed or modified items touch the DOM.
  function reconcileKeyed(list,entries,emptyText){
    if(!list)return;
    if(!entries.length){
      if(list.childElementCount!==1||list.firstElementChild.dataset.cardKey||list.firstElementChild.textContent!==emptyText){
        list.replaceChildren(friendEmpty(emptyText));
      }
      return;
    }
    const existing=new Map();
    for(const node of list.children)if(node.dataset.cardKey)existing.set(node.dataset.cardKey,node);
    const keep=new Set();
    const nodes=entries.map(entry=>{
      const prev=existing.get(entry.key);
      if(prev&&prev.dataset.cardSig===entry.sig){keep.add(prev);return prev;}
      const fresh=entry.build();
      fresh.dataset.cardKey=entry.key;
      fresh.dataset.cardSig=entry.sig;
      keep.add(fresh);
      return fresh;
    });
    for(const node of [...list.children])if(!keep.has(node))node.remove();
    nodes.forEach((node,index)=>{if(list.children[index]!==node)list.insertBefore(node,list.children[index]??null);});
  }
  function renderProfile(){
    const signedIn=Boolean(status?.signedIn);
    const nextName=signedIn?'@'+status.username:'';
    if($('profile-name').textContent!==nextName)$('profile-name').textContent=nextName;
    $('profile-open').disabled=working;
    $('profile-status').textContent=status?.detail||'Account directory is not configured. Local hosting still works.';
    $('account-profile-form').hidden=!signedIn;
    // Explicit recovery stays available even after an ambiguous save or while a cached session is offline.
    $('profile-signin').hidden=false;
    $('profile-signin').textContent=signedIn?'Sign in again':'Sign in or create an account';
    // Signed in, re-signing in is a recovery option, not the main action of Account settings: a quiet link.
    $('profile-signin').className=signedIn?'text-button':'button button-primary';
    $('profile-signin-lead').hidden=!signedIn;
    $('profile-signin').disabled=working||!status?.configured;
    for(const n of $('account-profile-form').querySelectorAll('input,button'))n.disabled=working||!status?.online;
    $('profile-close').disabled=working;
  }
  function render(){
    renderProfile(); renderGroups(); routeControls();
    if(!status)return;
    const signedIn=Boolean(status.signedIn), online=Boolean(status.online)&&!working, interactive=online&&!working;
    $('friends-panel').dataset.signedIn=String(signedIn);
    $('account-heading').textContent=status.signedIn?`@${status.username}`:'Your Seed Hosting account';
    $('account-avatar').hidden=!status.signedIn;
    if(status.signedIn&&$('account-avatar').dataset.paintedFor!==status.username){$('account-avatar').dataset.paintedFor=status.username;withLook($('account-avatar'),status.username);}
    $('account-status').textContent=status.detail;
    $('account-directory-note').textContent=status.configured?'Shared directory for usernames; worlds stay local.':'Local hosting works without an account.';
    $('account-directory-note').dataset.hint=status.configured?'Usernames are shared with people using this same account directory. Your world files stay on your PCs.':'Connect this build to a shared directory to use usernames.';
    $('account-open').hidden=status.signedIn;
    $('account-open').disabled=!status.configured||working;
    $('account-signout').hidden=!status.signedIn;
    $('account-signout').disabled=working||!status.online;
    // Ordinary friends: requests and the accepted list, without any hosting controls here.
    $('friend-add-form').hidden=!signedIn||!friendSeamAvailable;
    for(const id of ['friend-add-username','friend-add-submit','friend-requests-refresh']) $(id).disabled=!interactive||!friendSeamAvailable;
    for(const b of $('friend-request-list').querySelectorAll('button'))b.disabled=!interactive;
    for(const b of $('account-friends-list').querySelectorAll('button'))b.disabled=!interactive;
    // Hosting lives only on the selected world's Sharing → Group page.
    $('hosting-open-account').hidden=!status.configured||signedIn;
    $('hosting-open-account').disabled=working;
    $('hosting-status').textContent=!signedIn?(status.configured?'Sign in to invite friends to host with you.':'Hosting with friends needs a Seed Hosting account, and this copy of the app has no account directory set up.'):!status.online?'Your account is offline; hosting actions are paused.':hasGroup?'Your hosting group is ready. Invite a friend to host this server.':'This world has no hosting group yet.';
    $('hosting-create-group').hidden=!signedIn||hasGroup;
    // With a group, the members list and the invite list say it; the line only speaks when something is off.
    $('hosting-status').hidden=signedIn&&Boolean(status.online)&&hasGroup;
    // Signed out with no group there are no members to show and nobody to invite: one line and Sign in, nothing else.
    $('hosting-card').dataset.state=!signedIn&&!hasGroup?'signed-out':hasGroup?'group':'no-group';
    // Signed out, one line says what this page is for; signed in, the group (or how to make one) speaks for itself.
    $('hosting-intro').hidden=signedIn;
    $('hosting-server-name').textContent=serverName||'this server';
    $('hosting-add-form').hidden=!signedIn;
    for(const id of ['hosting-start-group','hosting-add-username','hosting-add-submit','hosting-requests-refresh']) $(id).disabled=!interactive;
    for(const b of $('hosting-friend-list').querySelectorAll('button'))b.disabled=!interactive||!hasGroup;
    for(const b of $('hosting-request-list').querySelectorAll('button'))b.disabled=!interactive;
    if($('account-dialog').open)renderAccountForm();
    const setupStatus=$('setup-friends-status');
    if(setupStatus) setupStatus.textContent=!selectedServerId?'Create or select a world first.':signedIn?(hasGroup?`Hosting group · ${serverName}`:''):'Sign in to share hosting.';
    renderGuideGroup();
    $('setup-friend-add-form').hidden=!signedIn||!friendSeamAvailable;
    $('setup-open-friends').hidden=signedIn;
    $('setup-friend-request-list').hidden=!signedIn;
    for(const id of ['setup-friend-username','setup-friend-send'])$(id).disabled=!signedIn||!interactive||!friendSeamAvailable;
    for(const b of $('setup-friend-request-list').querySelectorAll('button'))b.disabled=!interactive;
  }
  function syncInboxAndAlerts(){
    const signedIn=Boolean(status?.signedIn);
    const activeFriendReqs=signedIn?friendRequests:[];
    const activeHostingReqs=signedIn?hostingRequests:[];
    const total=activeFriendReqs.length+activeHostingReqs.length;
    $('friends-inbox').hidden=total===0;
    $('friend-requests-count').textContent=total?String(total):'';
    const navBadge=$('nav-requests-count');
    if(navBadge){navBadge.textContent=total?String(total):'';navBadge.hidden=total===0;}
    const friendsTab=$('friends-tab');
    if(friendsTab){
      friendsTab.dataset.inboxCount=String(total);
      if(typeof window.seedSyncFriendsTabLabel==='function')window.seedSyncFriendsTabLabel();
      else if(total)friendsTab.setAttribute('aria-label',`Friends, ${total} waiting`);
      else friendsTab.removeAttribute('aria-label');
    }
    $('friend-request-list').classList.toggle('is-empty',activeFriendReqs.length===0);
    $('hosting-request-list').classList.toggle('is-empty',activeHostingReqs.length===0);
    if(!signedIn){
      window.seedNotifications?.requests([],[]);
      if(lastAlertCount!==0&&lastAlertCount!==null){
        lastAlertCount=0;
        void window.seedhost.call('friendAlerts',{count:0,alert:null}).catch(()=>{});
      }
      return;
    }
    if(!listsLoaded)return;
    window.seedNotifications?.requests(activeFriendReqs,activeHostingReqs);
    const items=[];
    for(const r of activeFriendReqs){
      const from=String(r.from).toLowerCase();
      items.push({key:'friend:'+r.id,kind:'friend',from});
    }
    for(const r of newestFirst(activeHostingReqs)){
      const from=String(r.from||'').toLowerCase();
      const groupName=validText(r.group)?String(r.group).replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,100):'';
      items.push({key:'hosting:'+r.id,kind:'hosting',from,group:groupName});
    }
    if(!alertsPrimed){
      for(const it of items)alertSeen.add(it.key);
      alertsPrimed=true;
      lastAlertCount=total;
      void window.seedhost.call('friendAlerts',{count:total,alert:null}).catch(()=>{});
      return;
    }
    const fresh=items.filter(it=>!alertSeen.has(it.key));
    for(const it of fresh){
      alertSeen.add(it.key);
      if(alertSeen.size>500)alertSeen.delete(alertSeen.values().next().value);
      // No toast: the notification system (notifications.js) shows the banner, the badges and the Windows notification.
    }
    let alertPayload=null;
    for(const it of fresh){
      if(!/^[a-z0-9_]{3,24}$/.test(it.from))continue;
      if(it.kind==='hosting'&&!it.group)continue;
      alertPayload=it.kind==='hosting'?{kind:'hosting',from:it.from,group:it.group}:{kind:'friend',from:it.from};
      break;
    }
    if(alertPayload||total!==lastAlertCount){
      lastAlertCount=total;
      void window.seedhost.call('friendAlerts',{count:total,alert:alertPayload}).catch(()=>{});
    }
  }
  function renderFriendLists(){
    const signedIn=Boolean(status?.signedIn);
    $('friends-count').textContent=friends.length?String(friends.length):'';
    $('friend-requests-refresh').hidden=!signedIn;
    if(!signedIn){
      reconcileKeyed($('friend-request-list'),[],'Sign in to get friend requests.');
      reconcileKeyed($('account-friends-list'),[],'Sign in to see your friends.');
      renderHostingLists();
      return;
    }
    if(!friendSeamAvailable){
      reconcileKeyed($('friend-request-list'),[],friendSeamNotice);
      reconcileKeyed($('account-friends-list'),[],friendSeamNotice);
      renderHostingLists();
      return;
    }
    const requestEntries=(feedbackId,inbox)=>friendRequests.map(r=>({
      key:r.id,
      sig:JSON.stringify([r.id,r.from,inbox]),
      build:()=>{
        const li=element('li',inbox?'account-request inbox-card':'account-request');
        li.dataset.friendRequest=r.id; li.dataset.initial=r.from.slice(0,1).toUpperCase(); withLook(li,r.from);
        const title=element('p','inbox-title');
        title.append(element('strong','','@'+r.from),document.createTextNode(' wants to be friends'));
        li.append(title, element('p','field-help','Accepting adds them to your friends list. It never shares your worlds or hosting.'));
        const actions=element('div',inbox?'inbox-actions':'account-input-row');
        const accept=element('button',inbox?'button button-primary':'button button-primary button-small','Accept'); accept.type='button'; accept.dataset.friendAccept=r.id;
        accept.addEventListener('click',()=>{ if(!accept.disabled) void acceptFriendRequest(r,feedbackId); });
        const decline=element('button',inbox?'button':'text-button','Decline'); decline.type='button'; decline.dataset.friendDecline=r.id;
        decline.addEventListener('click',()=>{ if(!decline.disabled) void declineFriendRequest(r,feedbackId); });
        actions.append(accept,decline); li.append(actions); return li;
      },
    }));
    for(const [list,feedback,inbox] of [['friend-request-list','account-friends-feedback',true],['setup-friend-request-list','setup-friend-feedback',false]]){
      reconcileKeyed($(list),requestEntries(feedback,inbox),'No friend requests waiting.');
    }
    const invitable=openGroups();
    const sortedFriends=[...friends].sort((a,b)=>{
      if(presence.supported){
        const ao=presence.online.has(a.username.toLowerCase())?0:1,bo=presence.online.has(b.username.toLowerCase())?0:1;
        if(ao!==bo)return ao-bo;
      }
      return a.username.localeCompare(b.username);
    });
    const friendEntries=sortedFriends.map(f=>{
      const online=presence.supported?presence.online.has(f.username.toLowerCase()):null;
      const friendInvitable=invitable.filter(g=>!isMemberOfGroup(g.fingerprint,f.username));
      const friendInvitableKey=friendInvitable.map(g=>[g.fingerprint,g.name,g.serverId]);
      return {
        key:f.username,
        sig:JSON.stringify([f.username,f.since,presence.supported,online,invitable.length>0,friendInvitableKey]),
        build:()=>{
          const li=element('li','friend-item'); li.dataset.friendUsername=f.username; li.dataset.initial=f.username.slice(0,1).toUpperCase(); withLook(li,f.username);
          const copy=element('div','friend-copy');
          copy.append(element('span','friend-name','@'+f.username));
          const when=friendWhen(f.since); if(when) copy.append(element('span','subtle-label',when));
          li.append(copy);
          if(presence.supported)li.append(presenceNode(Boolean(online),true));
          const menu=makeMenu(`More options for @${f.username}`,m=>{
            const items=[];
            if(friendInvitable.length){
              for(const g of friendInvitable){
                const inv=element('button','',`Invite to “${g.name}”`);inv.type='button';inv.dataset.friendInvite=g.fingerprint;
                inv.addEventListener('click',()=>{m.open=false;if(!inv.disabled)void inviteFriendToGroup(f.username,g);});
                items.push(inv);
              }
            }else if(invitable.length){
              items.push(element('p','','Already in all your hosting groups.'));
            }else{
              items.push(element('p','','Make a hosting group from a world (New group, or the world’s Sharing → Group) to invite friends.'));
            }
            const remove=element('button','is-danger','Remove friend'); remove.type='button'; remove.dataset.friendRemove=f.username;
            remove.setAttribute('aria-label','Remove @'+f.username+' from your friends');
            remove.addEventListener('click',()=>{m.open=false;if(!remove.disabled)void removeFriend(f.username);});
            items.push(remove);
            return items;
          });
          li.append(menu); return li;
        },
      };
    });
    reconcileKeyed($('account-friends-list'),friendEntries,'No friends yet. Add someone by username above.');
    renderHostingLists();
  }
  function renderHostingLists(){
    const signedIn=Boolean(status?.signedIn);
    $('hosting-requests-refresh').hidden=!signedIn;
    // Invite buttons only appear for accepted friends who are not already in this hosting group.
    const invitableFriends=signedIn?friends.filter(f=>!(hasGroup&&isMemberOfGroup(selectedGroupPin,f.username))):[];
    const inviteEntries=invitableFriends.map(f=>({
      key:f.username,
      sig:JSON.stringify([f.username,hasGroup,serverName]),
      build:()=>{
        const li=element('li','friend-item'); li.dataset.hostInviteUsername=f.username; li.dataset.initial=f.username.slice(0,1).toUpperCase(); withLook(li,f.username);
        li.append(element('span','friend-name','@'+f.username));
        const invite=element('button','button button-small','Invite');
        invite.type='button'; invite.dataset.hostInvite=f.username; invite.disabled=!hasGroup||working;
        invite.setAttribute('aria-label',`Invite @${f.username} to host ${serverName||'this server'}`);
        invite.title=hasGroup?`Invite @${f.username} to host ${serverName||'this server'}`:'Create your hosting group first';
        invite.addEventListener('click',()=>{ if(!invite.disabled) void inviteToHost(f.username); });
        li.append(invite); return li;
      },
    }));
    const emptyInviteText=!signedIn?'Sign in to invite friends to host.':!friends.length?'No friends yet. Add a friend by username above.':'All your friends are already in this hosting group.';
    reconcileKeyed($('hosting-friend-list'),inviteEntries,emptyInviteText);
    // Hosting invitations stay separate from ordinary friend requests and keep the endpoint/consent explanations.
    renderHostingRequests(signedIn,Boolean(status?.online));
    syncInboxAndAlerts();
    // Rebuilt buttons start enabled; apply the current busy/online state right away.
    const interactive=Boolean(status?.online)&&!working;
    for(const b of $('friend-request-list').querySelectorAll('button'))b.disabled=!interactive;
    for(const b of $('account-friends-list').querySelectorAll('button'))b.disabled=!interactive;
    for(const b of $('hosting-request-list').querySelectorAll('button'))b.disabled=!interactive;
    for(const b of $('hosting-friend-list').querySelectorAll('button'))b.disabled=!interactive||!hasGroup;
  }
  const HOUR=3600000;
  const ago=ms=>ms<60000?'just now':ms<HOUR?`${Math.floor(ms/60000)} min ago`:ms<24*HOUR?`${Math.floor(ms/HOUR)} h ago`:`${Math.floor(ms/(24*HOUR))} d ago`;
  // Two invitations from one friend can name the same group (a closed one and its replacement): say when each was
  // sent and which is the newest.
  function invitationWhen(r){
    const sent=typeof r.sentAt==='number'&&Number.isFinite(r.sentAt)?`Sent ${ago(Math.max(0,Date.now()-r.sentAt))}`:'';
    const same=hostingRequests.filter(q=>q.from===r.from);
    const newest=same.reduce((a,b)=>(sentOrder(b)>sentOrder(a)?b:a),same[0]);
    const rank=same.length>1?(newest===r?`newest of ${same.length} invitations from @${r.from}`:`older invitation from @${r.from}`):'';
    return [sent,rank].filter(Boolean).join(' · ');
  }
  // Newest first whatever order the directory sends (older directories list the oldest first): the newest invitation
  // from a friend is the one that still works when an older one belongs to a group they closed.
  const sentOrder=r=>Number.isFinite(r?.sentAt)?r.sentAt:Number.isFinite(r?.expiresAt)?r.expiresAt:0;
  const newestFirst=list=>list.map((r,i)=>[r,i]).sort((a,b)=>sentOrder(b[0])-sentOrder(a[0])||a[1]-b[1]).map(([r])=>r);
  function hostingRequestCard(r,key){
    const li=element('li','account-request inbox-card'); li.dataset.hostingRequest=r.id; li.dataset.cardKey=key; li.dataset.initial=String(r.from).slice(0,1).toUpperCase(); withLook(li,r.from);
    const title=element('p','inbox-title');
    title.append(element('strong','','@'+r.from),document.createTextNode(` invited you to their hosting group “${r.group}”`));
    li.append(title);
    const when=element('p','field-help invitation-sent'); when.hidden=true; li.append(when);
    li.append(element('p','field-help','Accepting lets you take turns hosting and shares world-file access with this group. Only accept people you trust.'));
    const endpoint=r.controlEndpoint;
    if(endpoint&&/^(localhost|127(?:\.[0-9]{1,3}){3}|\[?::1\]?)$/i.test(endpoint.host))li.append(element('p','warning-copy','Same-PC only: this loopback route cannot connect a friend on another PC. The online account directory does not provide hosting transport. Ask the owner for a new invitation from their network or VPN. Only accept here for a same-PC test.'));
    const actions=element('div','inbox-actions');
    const accept=element('button','button button-primary','Accept'); accept.type='button'; accept.dataset.accountAccept=r.id;
    accept.addEventListener('click',()=>{ if(!accept.disabled) void acceptHostingRequest(r); });
    const decline=element('button','button','Decline'); decline.type='button'; decline.dataset.accountDecline=r.id;
    decline.addEventListener('click',()=>{ if(!decline.disabled) void declineHostingRequest(r); });
    actions.append(accept,decline); li.append(actions);
    const details=element('details','invite-details');
    details.append(element('summary','','Connection details'));
    const route=element('p','invitation-route');
    route.textContent=endpoint?`Group connection: ${endpoint.host}:${endpoint.port}${endpoint.privateRoute?' (a private route for the same network or VPN)':''}. If your PC can’t reach it directly, Seed Hosting connects through the SeedHost directory instead, encrypted end to end.`:'Seed Hosting connects to the group directly when it can, otherwise through the SeedHost directory, encrypted end to end.';
    details.append(route,element('p','','The owner’s PC must have Seed Hosting open while you accept. If accepting fails, check that it is open, then press Accept again.'));
    li.append(details);
    return li;
  }
  // Keyed per invitation: an unchanged card keeps its node (no rebuild, no entry animation, no Accept button swapped
  // mid-click), a removed one leaves in place and only a new one enters. Time and newest labels update inside cards.
  function renderHostingRequests(signedIn,online){
    const list=$('hosting-request-list');
    if(!hostingRequests.length){
      const text=signedIn&&online?'No hosting invitations waiting.':'Sign in to see hosting invitations.';
      if(list.childElementCount!==1||list.firstElementChild.dataset.cardKey||list.firstElementChild.textContent!==text)list.replaceChildren(friendEmpty(text));
      return;
    }
    const existing=new Map();for(const node of list.children)if(node.dataset.cardKey)existing.set(node.dataset.cardKey,node);
    const ordered=newestFirst(hostingRequests);
    const cards=ordered.map(r=>{const key=JSON.stringify([r.id,r.from,r.group,r.controlEndpoint??null]);return existing.get(key)??hostingRequestCard(r,key);});
    for(const node of [...list.children])if(!cards.includes(node))node.remove();
    cards.forEach((node,index)=>{if(list.children[index]!==node)list.insertBefore(node,list.children[index]??null);});
    cards.forEach((node,index)=>{const label=node.querySelector('.invitation-sent'),text=invitationWhen(ordered[index]);if(label.textContent!==text)label.textContent=text;label.hidden=!text;});
  }
  // Every mutation runs with a context + token guard: a sign-out, newer operation, or stale reply never renders.
  async function withOp(feedbackId, work){
    if(working) return;
    const worldGeneration=worldContext,worldScoped=feedbackId==='hosting-friend-feedback'||feedbackId==='setup-friend-feedback';
    working=true; delete $(feedbackId).dataset.tone; render();
    const finishLoading=window.seedLoading?.begin('Updating your account / friend connection…');
    const token=++opToken, generation=context;
    const current=()=>token===opToken&&generation===context&&(!worldScoped||worldGeneration===worldContext);
    try{ await work(current); }
    catch(e){ if(current()){ $(feedbackId).textContent=message(e); $(feedbackId).dataset.tone='error'; } }
    finally{ finishLoading?.(); if(token===opToken){working=false;render();if(updateAgain)void update();} }
  }
  async function readLists(current){
    const settled=await Promise.allSettled([window.seedhost.call('accountFriendRequests'),window.seedhost.call('accountFriends')]);
    if(!current())return false;
    friendSeamAvailable=settled.every(r=>r.status==='fulfilled'&&Array.isArray(r.value));
    if(!friendSeamAvailable){ friendRequests=[]; friends=[]; return true; }
    friendRequests=settled[0].value.filter(validFriendRequest); friends=settled[1].value.filter(validFriend);
    for(const row of inviteRows())if(row.stage==='pending'&&row.account===guideAccount()&&friends.some(f=>f.username===row.username))void sendGuideInvite(row);
    renderGuideGroup();
    return true;
  }
  async function acceptFriendRequest(r,feedbackId='account-friends-feedback'){
    const recordGuide=feedbackId==='setup-friend-feedback'?window.seedGuideFriends?.capture():null;
    await withOp(feedbackId, async current=>{
      const result=await window.seedhost.call('accountFriendAccept',{id:r.id});
      if(!current())return;
      if(result?.added!==true||!validUsername(result.username)||result.username!==r.from)throw new Error('The friend request could not be confirmed. Refresh and check before retrying.');
      const friendsList=await window.seedhost.call('accountFriends');
      if(!current())return;
      if(!Array.isArray(friendsList)||!friendsList.some(f=>f?.username===result.username))throw new Error('The account directory did not confirm this friend. Refresh and check before retrying.');
      if(recordGuide && !await recordGuide('accepted',current))return;
      if(!current())return;
      friends=friendsList.filter(validFriend); friendRequests=friendRequests.filter(q=>q.id!==r.id);
      renderFriendLists(); window.seedSounds?.action('accountFriendAccept');
      $(feedbackId).textContent=`You and @${result.username} are now friends. This grants no hosting or world-file access; invite them to a group from a world’s Sharing → Group when you want to share.`;
    });
  }
  async function declineFriendRequest(r,feedbackId='account-friends-feedback'){
    await withOp(feedbackId, async current=>{
      const result=await window.seedhost.call('accountFriendDecline',{id:r.id});
      if(!current())return;
      if(result?.declined!==true||result.id!==r.id)throw new Error('The friend request could not be declined. Refresh and check before retrying.');
      const requests=await window.seedhost.call('accountFriendRequests');
      if(!current())return;
      if(!Array.isArray(requests)||requests.some(q=>q.id===r.id))throw new Error('The account directory did not confirm this decline. Refresh and check before retrying.');
      friendRequests=requests.filter(validFriendRequest);
      renderFriendLists();
      $(feedbackId).textContent=`Friend request from @${r.from} declined.`;
    });
  }
  async function removeFriend(username){
    await withOp('account-friends-feedback', async current=>{
      const result=await window.seedhost.call('accountFriendRemove',{username});
      if(!current())return;
      if(result?.removed!==true||result.username!==username)throw new Error('The friend could not be removed. Refresh and check before retrying.');
      const friendsList=await window.seedhost.call('accountFriends');
      if(!current())return;
      if(!Array.isArray(friendsList)||friendsList.some(f=>f?.username===username))throw new Error('The account directory did not confirm this removal. Refresh and check before retrying.');
      friends=friendsList.filter(validFriend);
      renderFriendLists();
      $('account-friends-feedback').textContent=`@${username} was removed from your friends. They keep no hosting or world-file access from this.`;
    });
  }
  // Scope deferred invitations to the original directory, account and group, never the selected world on retry.
  const guideStorage='seedhost.guide.invites.v1';
  function inviteRows(){
    try {return JSON.parse(localStorage.getItem(guideStorage)||'[]').filter(x=>x && x.until>Date.now() && validPin(x.fingerprint) && validUsername(x.username));} catch {return [];}
  }
  function guideAccount(){return JSON.stringify([status?.directoryFingerprint,status?.username]);}
  const sending=new Set();
  const inviteKey=row=>JSON.stringify([row.account,row.serverId,row.fingerprint,row.username]);
  function rememberInvite(row){
    const rest=inviteRows().filter(x=>inviteKey(x)!==inviteKey(row));
    if(row.stage)rest.push(row);
    localStorage.setItem(guideStorage,JSON.stringify(rest.slice(-200)));
    renderGuideGroup();
  }
  function newInvite(username){return {account:guideAccount(),username,serverId:selectedServerId,fingerprint:selectedGroupPin,stage:'pending',until:Date.now()+7*86400000};}
  async function sendGuideInvite(row,manual=false){
    const key=inviteKey(row);
    if(sending.has(key)||row.account!==guideAccount()||!status?.online||!friends.some(f=>f.username===row.username))return;
    sending.add(key);
    try {
      const {username,fingerprint,serverId}=row;
      const response=await window.seedhost.call('accountSend',{username,fingerprint,serverId});
      if(response?.group!==fingerprint||response.username!==username)throw new Error('Could not verify the invitation.');
      if(manual&&row.account===guideAccount()&&selectedGroupPin===fingerprint&&selectedServerId===serverId)window.seedSounds?.action('accountSend');
      rememberInvite({...row,stage:'sent'});
      if(selectedGroupPin===fingerprint)$('setup-friend-feedback').textContent=`Invited @${username}. ${response.versionWarning||''}`;
    } catch(e) {
      rememberInvite({...row,stage:'retry'});
      if(selectedGroupPin===row.fingerprint)$('setup-friend-feedback').textContent=message(e);
    } finally {sending.delete(key);renderGuideGroup();}
  }
  function renderGuideGroup(){
    if(!$('setup-group-choice'))return;
    $('setup-group-choice').hidden=hasGroup||!selectedServerId;
    $('setup-create-group').disabled=!status?.online||!status?.signedIn||working;
    $('setup-friend-only').hidden=!status?.signedIn || $('setup-group-people').dataset.only===selectedServerId;
    $('setup-group-people').hidden=(!hasGroup && !!selectedServerId && !$('setup-friend-only').hidden)||!status?.signedIn;
    $('setup-invite-title').hidden=$('setup-invite-help').hidden=!hasGroup;
    $('setup-friend-send').textContent=hasGroup?'Add & invite':'Send friend request';
    $('setup-invites').hidden=!hasGroup;
    if(!hasGroup||!status?.signedIn)return;
    const rows=inviteRows().filter(x=>x.account===guideAccount()&&x.fingerprint===selectedGroupPin&&x.serverId===selectedServerId);
    const list=$('setup-invites'),pending=$('setup-pending');
    const joinedSet=new Set(friends.filter(f=>isMemberOfGroup(selectedGroupPin,f.username)).map(f=>f.username));
    const signature=JSON.stringify([selectedGroupPin,rows,friends.map(f=>f.username),[...joinedSet],status.online,working,[...sending]]);
    if(list.dataset.sig===signature)return;
    list.dataset.sig=signature;list.replaceChildren();pending.replaceChildren();
    for(const f of friends){
      if(joinedSet.has(f.username)){
        const li=element('li','is-member');
        li.append(element('span','',`@${f.username}`),element('span','subtle-label','In group'));
        list.append(li);
        continue;
      }
      const row=rows.find(x=>x.username===f.username)??newInvite(f.username);
      const li=element('li',''),btn=element('button','button button-small',row.stage==='sent'?'Invited':row.stage==='retry'?'Retry':'Invite');
      btn.type='button';btn.dataset.setupInvite=f.username;btn.disabled=working||!status.online||row.stage==='sent'||sending.has(inviteKey(row));
      btn.onclick=()=>{btn.disabled=true;void sendGuideInvite(row,true);};
      li.append(element('span','',`@${f.username}`),btn);list.append(li);
    }
    for(const row of rows.filter(x=>x.stage==='pending')){
      const item=element('div',''),cancel=element('button','text-button','Cancel invite');
      cancel.type='button';cancel.disabled=sending.has(inviteKey(row));cancel.onclick=()=>rememberInvite({...row,stage:null});
      item.append(element('span','',`@${row.username} · Waiting for acceptance`),cancel);pending.append(item);
    }
  }
  $('setup-friend-only')?.addEventListener('click',()=>{$('setup-group-people').dataset.only=selectedServerId;renderGuideGroup();$('setup-friend-username').focus();});
  $('setup-group-skip')?.addEventListener('click',()=>$('setup-skip').click());
  $('setup-create-group')?.addEventListener('click',()=>{
    const id=selectedServerId;
    if(!id||hasGroup||working||!status?.online)return;
    void withOp('setup-friend-feedback',async current=>{
      const check=await window.seedhost.call('getState');
      if(!current()||check?.server?.id!==id||check.relay)return;
      const result=await window.seedhost.call('accountStartGroup');
      const live=await window.seedhost.call('getState');
      if(!result?.created||live?.server?.id!==id||!validPin(live.relay?.fingerprint))throw new Error('Could not confirm the group.');
      if(current()){syncWorld(live);render();changed();window.seedSounds?.action('accountStartGroup');}
    });
  });
  function bindFriendAdd(formId,inputId,submitId,feedbackId){
    $(formId).addEventListener('submit',event=>{
      event.preventDefault(); if($(submitId).disabled||!$(formId).reportValidity())return;
      const username=$(inputId).value.trim().toLowerCase();
      if(!validUsername(username)){$(feedbackId).textContent='Enter a username: 3–24 letters, numbers or underscores.';return;}
      if(status?.username===username){$(feedbackId).textContent='That is your own username. Sign in as a different account to add friends by username.';return;}
      const invite=feedbackId==='setup-friend-feedback'&&hasGroup?newInvite(username):null;
      const recordGuide=feedbackId==='setup-friend-feedback'?window.seedGuideFriends?.capture():null;
      void withOp(feedbackId, async current=>{
        const result=await window.seedhost.call('accountFriendSend',{username});
        if(!current())return;
        const mutual=result?.added===true&&result.username===username;
        if(!mutual&&(result?.sent!==true||result.username!==username||!validText(result.id)))throw new Error('The friend request could not be confirmed. Refresh and check before retrying.');
        if(invite)rememberInvite(invite);
        if(!await readLists(current))return;
        if(recordGuide && !await recordGuide(mutual?'accepted':'request-pending',current))return;
        if(!current())return;
        $(inputId).value=''; renderFriendLists(); window.seedSounds?.action('accountFriendSend');
        $(feedbackId).textContent=mutual?`@${username} had already asked — you’re friends now.`:`Friend request sent to @${username}. They accept it in their app.`;
      });
    });
  }
  async function inviteToHost(username){
    const fingerprint=selectedGroupPin,serverId=selectedServerId,targetName=serverName;
    await withOp('hosting-friend-feedback', async current=>{
      if(!validPin(fingerprint)||!validText(serverId))throw new Error('Create this world’s hosting group first (Sharing → Group).');
      const result=await window.seedhost.call('accountSend',{username,fingerprint,serverId});
      if(!current())return;
      if(!result||result.username!==username||result.group!==fingerprint)throw new Error('The hosting invitation was not confirmed for this server’s group. Refresh and check before retrying.');
      const friendsList=await window.seedhost.call('accountFriends');
      if(!current())return;
      if(!Array.isArray(friendsList)||!friendsList.some(f=>f?.username===username))throw new Error('The account directory did not confirm this friend before inviting.');
      window.seedSounds?.action('accountSend');
      // The directory knows when the friend's Seed Hosting is too old to accept or host with this group: say so now.
      const versionWarning=validText(result.versionWarning)&&result.versionWarning.length<=600?' '+result.versionWarning:'';
      $('hosting-friend-feedback').textContent=`Hosting invitation sent to @${username} for “${targetName||'this server'}”. They accept it in their app; accepting shares hosting and world-file access with your group.${versionWarning}`;
      if(versionWarning)$('hosting-friend-feedback').dataset.tone='warning';
    });
  }
  async function inviteFriendToGroup(username,group){
    await withOp('account-friends-feedback', async current=>{
      const result=await window.seedhost.call('accountSend',{username,fingerprint:group.fingerprint,serverId:group.serverId??null});
      if(!current())return;
      if(!result||result.username!==username||result.group!==group.fingerprint)throw new Error('The hosting invitation could not be confirmed. Refresh and check before retrying.');
      window.seedSounds?.action('accountSend');
      const versionWarning=validText(result.versionWarning)&&result.versionWarning.length<=600?' '+result.versionWarning:'';
      $('account-friends-feedback').textContent=`Invitation sent to @${username} for “${group.name}”. They can accept it from their Friends tab.${versionWarning}`;
      if(versionWarning)$('account-friends-feedback').dataset.tone='warning';
    });
  }
  async function removeClosedGroup(g){
    await withOp('hosting-group-feedback', async current=>{
      if(g.serverId&&g.serverId!==selectedServerId){await window.seedhost.call('selectServer',{id:g.serverId});if(!current())return;}
      const result=await window.seedhost.call('leaveGroup',{id:g.serverId??null,fingerprint:g.fingerprint});
      if(!current())return;
      if(result?.left!==true)throw new Error('Could not remove that group right now. Check groups and try again.');
      groupChecks.delete(g.fingerprint);
      hostingGroups=hostingGroups.filter(entry=>entry.fingerprint!==g.fingerprint);
      await readGroups(current);
      if(!current())return;
      renderFriendLists(); window.seedSounds?.action('leaveGroup');
      $('hosting-group-feedback').textContent=`Removed “${g.name}” from your hosting groups.`;
      changed();
    });
  }
  async function leaveGroupFromFriends(g){
    await withOp('hosting-group-feedback', async current=>{
      if(g.serverId&&g.serverId!==selectedServerId){await window.seedhost.call('selectServer',{id:g.serverId});if(!current())return;}
      const result=await window.seedhost.call('leaveGroup',{id:g.serverId??null,fingerprint:g.fingerprint});
      if(!current())return;
      if(result?.left!==true)throw new Error('Could not leave that group right now. Check groups and try again.');
      groupChecks.delete(g.fingerprint);
      hostingGroups=hostingGroups.filter(entry=>entry.fingerprint!==g.fingerprint);
      await readGroups(current);
      if(!current())return;
      renderFriendLists(); window.seedSounds?.action('leaveGroup');
      $('hosting-group-feedback').textContent=`Left “${g.name}”.`;
      window.seedToast?.(`Left “${g.name}”`,'success',3000,null);
      changed();
    });
  }
  async function disbandGroupFromFriends(g){
    await withOp('hosting-group-feedback', async current=>{
      if(!validText(g.serverId))throw new Error('Open this group’s server to disband it.');
      if(g.serverId!==selectedServerId){await window.seedhost.call('selectServer',{id:g.serverId});if(!current())return;}
      const result=await window.seedhost.call('disbandGroup',{id:g.serverId,fingerprint:g.fingerprint});
      if(!current())return;
      if(result?.waitingFor){$('hosting-group-feedback').textContent=`Waiting for ${result.waitingFor} to return the world.`;changed();return;}
      if(result?.disbanded!==true)throw new Error('Disband could not be confirmed. Check groups before retrying.');
      groupChecks.delete(g.fingerprint);
      hostingGroups=hostingGroups.filter(entry=>entry.fingerprint!==g.fingerprint);
      await readGroups(current);
      if(!current())return;
      renderFriendLists(); window.seedSounds?.action('disbandGroup');
      $('hosting-group-feedback').textContent=`Disbanded “${g.name}”. Your world stays on this PC.`;
      window.seedToast?.(`Disbanded “${g.name}”`,'success',3000,null);
      changed();
    });
  }
  async function readHostingRequests(current){
    const requests=await window.seedhost.call('accountRequests');
    if(current()&&Array.isArray(requests)){hostingRequests=requests;renderHostingLists();}
  }
  // A failed acceptance names one plain reason; Copy details puts what the owner needs on the clipboard.
  function showAcceptFailure(failure){
    const feedback=$('hosting-request-feedback');
    const copy=element('button','button button-small accept-failure-copy','Copy details'); copy.type='button'; copy.dataset.copyAcceptDetails='';
    copy.addEventListener('click',async()=>{
      try{await navigator.clipboard.writeText(failure.details);copy.textContent='Copied ✓';setTimeout(()=>{if(copy.isConnected)copy.textContent='Copy details';},2000);}
      catch{copy.textContent='Copy failed — select the text instead';}
    });
    feedback.replaceChildren(element('span','',failure.message+' '),copy);
    feedback.dataset.tone='error';
  }
  const validFailure=f=>f&&typeof f==='object'&&validText(f.message)&&typeof f.details==='string'&&f.details.length<=8000;
  async function acceptHostingRequest(r){
    await withOp('hosting-request-feedback', async current=>{
      let result;
      try{result=await window.seedhost.call('accountAccept',{id:r.id});}
      catch(error){
        // An invitation refused by its closed group was removed from the directory: show the inbox as it is now, in
        // place (only that card leaves), then the reason.
        if(current())await readHostingRequests(current).catch(()=>undefined);
        throw error;
      }
      if(!current())return;
      if(result?.joined===false&&validFailure(result.failure)){
        // The invitation stays (unless it was removed because its group closed): show the inbox as it is now, then why.
        await readHostingRequests(current).catch(()=>undefined);
        if(current())showAcceptFailure(result.failure);
        return;
      }
      const saved=await window.seedhost.call('getState');
      if(!current())return;
      const endpoint=r.controlEndpoint;
      // Two truthful enrollment shapes: bound to this world's group, or recorded as a joined group without a local
      // world yet (pendingGroups). Both are durable readback; neither downloads, starts or replaces any world.
      const trustedPin=result?.fingerprint;
      const matches=g=>validText(g?.name)&&g.name===r.group&&validPin(g.fingerprint)&&(!trustedPin||g.fingerprint===trustedPin);
      const pending=Array.isArray(saved?.pendingGroups)?saved.pendingGroups.find(matches):null;
      const savedServer=validPin(trustedPin)&&validText(result?.serverId)?saved?.servers?.find(s=>s.id===result.serverId&&s.group?.fingerprint===trustedPin):null;
      const bound=matches(saved?.relay)?saved.relay:savedServer?{fingerprint:trustedPin,name:result.group}:null;
      const binding=pending||bound;
      const peer=binding?.endpoint||saved?.peers?.find(p=>validPin(p.fingerprint)&&p.fingerprint===binding?.fingerprint);
      const scopeMatches=Boolean(result)&&(!('serverId' in result)||(result.serverId===null?Boolean(pending):validText(result.serverId)&&saved?.servers?.some(s=>s.id===result.serverId&&s.group?.fingerprint===trustedPin)));
      if(result?.joined!==true||!scopeMatches||!validText(r.group)||result.group!==r.group||!binding||!peer||!endpoint||!validText(endpoint.host)||!validText(peer.host)||!validPort(endpoint.port)||!validPort(peer.port)||![endpoint.host,endpoint.alternateHost].includes(peer.host)||peer.port!==endpoint.port||('fingerprint' in result&&!validPin(trustedPin))||('requestId' in result&&result.requestId!==r.id))throw new Error('Group enrollment could not be confirmed. This PC may already be enrolled; refresh members and check the group before retrying.');
      window.seedSounds?.action('accountAccept');
      $('hosting-request-feedback').textContent=bound?(saved.server?`Joined ${result.group}. Your existing world stays on this PC; nothing was downloaded or started.`:`Joined ${result.group}. Your world has not been downloaded or started.`):`Joined ${result.group}. The shared world is not on this PC yet; nothing was downloaded, started or changed. Use Friends → Your hosting groups → Start server to choose where to save it, sync the latest safely stopped world and host it. Active or unknown holders cannot be taken over.`;
      await readGroups(current);
      if(!current())return;
      render(); changed();
      const requests=await window.seedhost.call('accountRequests');
      if(!current())return;
      hostingRequests=Array.isArray(requests)?requests:hostingRequests.filter(q=>q.id!==r.id);
      renderHostingLists();
    });
  }
  async function declineHostingRequest(r){
    await withOp('hosting-request-feedback', async current=>{
      await window.seedhost.call('accountDecline',{id:r.id});
      if(!current())return;
      const requests=await window.seedhost.call('accountRequests');
      if(!current())return;
      if(!Array.isArray(requests))throw new Error('The account directory did not confirm this decline. Refresh and check before retrying.');
      hostingRequests=requests;
      renderHostingLists();
      $('hosting-request-feedback').textContent='Invitation declined.';
    });
  }
  async function refreshLists(){
    if(!status?.signedIn||working||checking)return;
    checking=true;
    const finishLoading=window.seedLoading?.begin('Refreshing friends and requests…');
    const token=++opToken, generation=context;
    const current=()=>token===opToken&&generation===context;
    try{
      if(!await readLists(current))return;
      if(status.online){
        await readPresence(current);
        if(!current())return;
        const requests=await window.seedhost.call('accountRequests');
        if(current()&&Array.isArray(requests))hostingRequests=requests;
      }
      if(current())await readGroups(current);
      if(current()){listsLoaded=true;renderFriendLists();}
      // Asking every group's always-on PC is a network round trip each: do it while Friends is open (and once at start),
      // at most every 15 seconds, and never hold the rest of the refresh for it.
      const inviteListShown=$('hosting-friend-list')?.offsetParent!==null||Boolean($('setup-dialog')?.open);
      if(current()&&status.signedIn&&(!$('friends-panel').hidden||inviteListShown||!groupCheckAt)&&Date.now()-groupCheckAt>15000)void checkGroups(true);
    }catch(e){ if(current())$('account-friends-feedback').textContent=message(e); }
    finally{ finishLoading?.(); checking=false; if(updateAgain&&!working){updateAgain=false;void update();} }
  }
  let updateAgain=false;
  // Directory polling backs off while the service is unreachable (each attempt can cost a TLS timeout), and snaps
  // back to normal on success, window focus or the network coming back.
  const POLL_BASE=15000,POLL_MAX=300000;let pollDelay=POLL_BASE,pollTimer=null,pollHealthy=true;
  function schedulePoll(){clearTimeout(pollTimer);pollTimer=setTimeout(()=>{void update().finally(schedulePoll);},document.hidden?Math.max(pollDelay,60000):pollDelay);}
  function pollSoon(){if(pollDelay!==POLL_BASE||!pollHealthy){pollDelay=POLL_BASE;void update().finally(schedulePoll);}}
  async function update(){
    if(checking){updateAgain=true;return;}checking=true;
    const token=opToken, before=context;
    let generation=before;pollHealthy=true;
    const current=()=>token===opToken&&generation===context;
    try{
      const next=(await window.seedhost.call('accountStatus'))??{configured:false,signedIn:false,online:false,username:null,detail:'Account directory is not configured.'};
      if(!current())return;
      // Polling may observe a remote rename, but must not overwrite a newer local login/logout.
      applyStatus(next);generation=context;renderFriendLists();render();
      pollHealthy=!(next.configured&&next.signedIn&&next.online===false);
      const worldGeneration=worldContext;
      const state=await window.seedhost.call('getState');
      if(!current())return;
      if(worldGeneration===worldContext)syncWorld(state);
      if(!working){
        if(status.signedIn){
          // Offline: keep the last verified lists on screen instead of paying two more directory timeouts.
          if(status.online&&!await readLists(current))return;
          if(status.online){await readPresence(current);if(!current())return;}
          // A brief directory outage must not make the invitation vanish and reappear (flicker): keep the last
          // verified list visible; render() disables Accept/Decline until the directory answers again.
          if(status.online){const hosting=await window.seedhost.call('accountRequests');if(!current())return;if(Array.isArray(hosting))hostingRequests=hosting;}
          await readGroups(current);if(!current())return;
          listsLoaded=true;
        }else{friendRequests=[];friends=[];hostingRequests=[];hostingGroups=[];presence={supported:false,online:new Set()};}
        renderFriendLists();
      }else updateAgain=true;
      render();
      if(status.configured&&!status.signedIn&&!prompted&&!document.body.classList.contains('is-splashing'))openAccount('register',true);
    }catch(e){pollHealthy=false;if(current())$('account-status').textContent=message(e);}
    finally{checking=false;pollDelay=pollHealthy?POLL_BASE:Math.min(pollDelay*2,POLL_MAX);render();if(updateAgain&&!working){updateAgain=false;void update();}}
  }
  $('account-profile-form').addEventListener('submit',async event=>{
    event.preventDefault();if(working||!status?.signedIn||!status.online||!$('account-profile-form').reportValidity())return;
    const username=$('profile-username').value.trim().toLowerCase(),newPassword=$('profile-new-password').value;
    if(newPassword!==$('profile-confirm-password').value){$('account-profile-feedback').textContent='The new passwords must match.';return;}
    if(username===status.username&&!newPassword){$('account-profile-feedback').textContent='No profile changes to save.';clearProfilePasswords();return;}
    const input={username,currentPassword:$('profile-current-password').value,...(newPassword?{newPassword}:{})};
    clearProfilePasswords();working=true;$('account-profile-feedback').textContent='Saving profile…';render();
    const finishLoading=window.seedLoading?.begin('Saving and checking your profile…');
    try{
      const result=await window.seedhost.call('accountUpdateProfile',input);
      const readBack=await window.seedhost.call('accountStatus');
      if(!result?.signedIn||result.username!==username||!readBack?.signedIn||!readBack.online||readBack.username!==username)throw new Error('The account directory did not confirm this change. Sign in again and check before retrying.');
      applyStatus(readBack);$('profile-username').value=status.username;
      $('account-profile-feedback').textContent='Saved profile and confirmed your username with the account directory.';changed();
    }catch(e){$('account-profile-feedback').textContent=message(e);}
    finally{input.currentPassword='';if('newPassword' in input)input.newPassword='';working=false;finishLoading?.();render();if(updateAgain)void update();}
  });
  $('profile-open').addEventListener('click',()=>{
    if(working)return;clearProfilePasswords();$('account-profile-feedback').textContent='';
    if(!status?.signedIn){openAccount('login');return;}
    $('profile-username').value=status?.username||'';renderProfile();$('profile-dialog').showModal();
    $('profile-dialog').scrollTop=0;markProfileSection();
  });
  // Profile · Account jump between the sheet's two sections; the one in view is marked as current while scrolling.
  const profileSection=name=>$(name==='account'?'profile-account':'profile-look');
  function markProfileSection(){
    const dialog=$('profile-dialog'),look=profileSection('look'),account=profileSection('account');
    const top=dialog.getBoundingClientRect().top+dialog.clientHeight/3;
    const current=look.hidden||account.getBoundingClientRect().top<=top||(dialog.scrollTop>0&&dialog.scrollTop+dialog.clientHeight>=dialog.scrollHeight-4)?'account':'look';
    for(const b of $('profile-nav').querySelectorAll('[data-profile-jump]')){if(b.dataset.profileJump===current)b.setAttribute('aria-current','true');else b.removeAttribute('aria-current');}
  }
  for(const b of $('profile-nav').querySelectorAll('[data-profile-jump]'))b.addEventListener('click',()=>{
    const target=profileSection(b.dataset.profileJump);if(target.hidden)return;
    const dialog=$('profile-dialog'),head=dialog.querySelector('.sheet-head');
    const reduced=document.documentElement.dataset.motion==='reduced'||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    dialog.scrollTo({top:Math.max(0,target.getBoundingClientRect().top-dialog.getBoundingClientRect().top+dialog.scrollTop-head.offsetHeight-8),behavior:reduced?'auto':'smooth'});
    for(const other of $('profile-nav').querySelectorAll('[data-profile-jump]')){if(other===b)other.setAttribute('aria-current','true');else other.removeAttribute('aria-current');}
  });
  $('profile-dialog').addEventListener('scroll',()=>markProfileSection(),{passive:true});
  $('profile-close').addEventListener('click',()=>{if(!working)$('profile-dialog').close();});
  $('profile-dialog').addEventListener('cancel',event=>{if(working)event.preventDefault();});
  $('profile-dialog').addEventListener('close',clearProfilePasswords);
  function renderAccountForm(){
    const unavailable=!status?.configured;
    $('account-unavailable').hidden=!unavailable;
    if(unavailable)$('account-unavailable').textContent=status?'No account directory is configured. Local hosting still works.':'Checking account availability…';
    $('account-submit').textContent=working?'Please wait…':mode==='register'?'Sign up':'Log in';
    for(const id of ['account-username','account-password','account-submit','account-mode'])$(id).disabled=working||unavailable;
    $('account-close').disabled=$('account-offline').disabled=working;
  }
  function setAccountMode(next){
    mode=next;
    $('account-form').dataset.mode=mode;
    const register=mode==='register';
    $('account-password').value='';
    $('account-password').minLength=register?12:4;
    $('account-password').autocomplete=register?'new-password':'current-password';
    $('account-username-help').hidden=$('account-password-help').hidden=!register;
    $('account-error').hidden=true;
    $('account-title').textContent=register?'Create an account':'Welcome back';
    $('account-question').textContent=register?'Already have an account?':'New to Seed Hosting?';
    $('account-mode').textContent=register?'Log in':'Sign up';
    renderAccountForm();
  }
  function openAccount(next,firstRun=false){
    if(working||$('account-dialog').open)return;
    prompted=true;
    $('account-offline').hidden=!firstRun;
    setAccountMode(next);
    $('account-dialog').showModal();
  }
  $('profile-signin').addEventListener('click',()=>{
    if(working||!status?.configured)return;
    $('profile-dialog').close();openAccount('login');
  });
  for(const id of ['account-open','hosting-open-account'])$(id).addEventListener('click',()=>openAccount('login'));
  for(const id of ['account-close','account-offline'])$(id).addEventListener('click',()=>{
    if(working)return;
    $('account-password').value='';$('account-dialog').close();
  });
  $('account-dialog').addEventListener('cancel',event=>{if(working)event.preventDefault();else $('account-password').value='';});
  $('account-mode').addEventListener('click',()=>{
    if(working)return;
    setAccountMode(mode==='register'?'login':'register');
    $($('account-username').value?'account-password':'account-username').focus();
  });
  $('account-form').addEventListener('submit',async event=>{
    event.preventDefault();if(working||!status?.configured||!$('account-form').reportValidity())return;
    working=true;$('account-error').hidden=true;render();
    const finishLoading=window.seedLoading?.begin(mode==='register'?'Creating your account…':'Signing in…');
    const credentials={username:$('account-username').value,password:$('account-password').value};
    $('account-password').value='';
    try{
      applyStatus(await window.seedhost.call(mode==='register'?'accountRegister':'accountLogin',credentials));
      const state=await window.seedhost.call('getState');
      hasGroup=Boolean(state?.relay); serverName=validText(state?.server?.name)?state.server.name:'';
      $('account-dialog').close();changed();
      await refreshLists();
    }
    catch(e){$('account-error').textContent=message(e);$('account-error').hidden=false;}
    finally{credentials.password='';working=false;finishLoading?.();render();void update();}
  });
  bindFriendAdd('friend-add-form','friend-add-username','friend-add-submit','account-friends-feedback');
  bindFriendAdd('setup-friend-add-form','setup-friend-username','setup-friend-send','setup-friend-feedback');
  bindFriendAdd('hosting-add-form','hosting-add-username','hosting-add-submit','hosting-friend-feedback');
  async function copyInstallLink(buttonId,feedbackId,worldScoped,explicitGroup=null){
    const btn=buttonId?$(buttonId):null,feedback=feedbackId?$(feedbackId):null;
    if(btn&&btn.disabled)return;
    const targetPin=explicitGroup?.fingerprint??(worldScoped&&hasGroup?selectedGroupPin:null);
    const targetServerId=explicitGroup?(explicitGroup.serverId??null):(worldScoped?selectedServerId:null);
    const fallbackName=explicitGroup?.name??(worldScoped&&validText(serverName)?serverName.trim():'');
    let invite=null;
    if(validPin(targetPin)){
      try{
        const created=await window.seedhost.call('createGroupInvite',{fingerprint:targetPin,serverId:targetServerId});
        if(created&&typeof created.code==='string'&&created.code.startsWith('SEEDHOST-'))invite=created;
      }catch{/* offline or test fixture without group invite creation — fall back cleanly to world/install link */}
    }
    const name=validText(invite?.worldName)?invite.worldName.trim():fallbackName;
    const username=status?.signedIn&&validUsername(status?.username)?status.username:'';
    const handle=username?`@${username}`:'';
    const query=[];
    if(name)query.push(`world=${encodeURIComponent(name)}`);
    if(username&&invite)query.push(`from=${encodeURIComponent(username)}`);
    const baseUrl=query.length?`https://seedhost.org/join?${query.join('&')}`:'https://seedhost.org/join';
    const url=invite?`${baseUrl}#code=${encodeURIComponent(invite.code)}`:baseUrl;
    const text=invite
      ?(name
        ?(handle?`Take turns hosting "${name}" with me in SeedHost (free & open-source): ${url} — open the link to join (invited by ${handle}).`:`Take turns hosting "${name}" in SeedHost (free & open-source): ${url} — open the link to join.`)
        :(handle?`Join my hosting group in SeedHost (free & open-source): ${url} (invited by ${handle}).`:`Join my hosting group in SeedHost (free & open-source): ${url}`))
      :name
        ?(handle?`Take turns hosting "${name}" with me in SeedHost (free & open-source): ${url} — install the app and add ${handle}.`:`Take turns hosting "${name}" in SeedHost (free & open-source): ${url}`)
        :(handle?`Download SeedHost (free & open-source) so we can share Minecraft server hosting, then add ${handle}: ${url}`:`Download SeedHost (free & open-source) to take turns hosting a Minecraft server together: ${url}`);
    const label=btn?(btn.dataset.label||btn.textContent):'';
    if(btn)btn.dataset.label=label;
    try{
      await navigator.clipboard.writeText(text);
      if(btn)btn.textContent='Copied ✓';
      if(feedback){
        delete feedback.dataset.tone;
        feedback.textContent=invite
          ?'Copied install link for this hosting group — friends with Seed Hosting open it to join right away, and friends without it download Seed Hosting and get prompted to join automatically.'
          :'Copied install link — paste it to a friend so they can download the app.';
      }
      if(btn)setTimeout(()=>{if(btn.isConnected)btn.textContent=label;},2000);
    }catch{
      if(feedback){feedback.dataset.tone='error';feedback.textContent=`Could not access clipboard. Share ${url} directly.`;}
    }
  }
  $('friends-share-link')?.addEventListener('click',()=>void copyInstallLink('friends-share-link','account-friends-feedback',false));
  $('hosting-share-link')?.addEventListener('click',()=>void copyInstallLink('hosting-share-link','hosting-friend-feedback',true));
  // ---- Group hosting deep links (protocol + post-install handoff + manual paste) ----
  let activeLinkInvite=null, linkInviteBusy=false, pendingLinkCheckInFlight=false;
  function validLinkInvite(v){return Boolean(v)&&typeof v==='object'&&validText(v.token)&&validText(v.relayName)&&validPin(v.relayFingerprint);}
  function closeLinkInviteDialog(dismiss=false){
    const dialog=$('group-invite-link-dialog');
    const token=dismiss?activeLinkInvite?.token:null;
    activeLinkInvite=null;
    if($('group-invite-link-error')){$('group-invite-link-error').textContent='';$('group-invite-link-error').hidden=true;}
    if(dialog?.open)dialog.close();
    if(token)void window.seedhost.call('dismissGroupInvite',{token}).catch(()=>{});
  }
  function defaultGroupJoinName(){
    if(status?.signedIn&&validUsername(status?.username))return status.username;
    return 'Friend';
  }
  function openPasteGroupInviteDialog(){
    const dialog=$('group-invite-link-dialog');
    if(!dialog||linkInviteBusy)return;
    activeLinkInvite=null;
    $('group-invite-link-title').textContent='Join a hosting group';
    $('group-invite-paste-section').hidden=false;
    $('group-invite-confirm-section').hidden=true;
    $('group-invite-link-error').hidden=true;
    $('group-invite-paste-input').value='';
    if(!dialog.open)dialog.showModal();
    $('group-invite-paste-input').focus();
  }
  function presentGroupInvite(invite){
    const dialog=$('group-invite-link-dialog');
    if(!dialog||!validLinkInvite(invite))return;
    if(dialog.open&&activeLinkInvite?.token===invite.token)return;
    if($('account-dialog')?.open)return;
    activeLinkInvite=invite;
    const label=validText(invite.world)?invite.world.trim():invite.relayName;
    const inviter=validUsername(invite.from)?` from @${invite.from}`:'';
    const via=invite.source==='clipboard'?'We found a group invite link you copied. ':'';
    $('group-invite-link-title').textContent='Join hosting group?';
    $('group-invite-link-summary').textContent=`${via}You were invited${inviter} to join “${label}”.`;
    const warn=$('group-invite-link-warning');
    const warnings=[];
    if(invite.expired)warnings.push('This PC’s clock thinks this invitation may have expired. You can still try joining if your clock is off, or ask your friend for a fresh link.');
    if(typeof invite.host==='string'&&/^(localhost|127(?:\.[0-9]{1,3}){3}|\[?::1\]?)$/i.test(invite.host))warnings.push('Same-PC address only: this link points to localhost and can only connect on the same computer.');
    warn.textContent=warnings.join(' ');
    warn.hidden=warnings.length===0;
    const nameInput=$('group-invite-link-name');
    nameInput.value=defaultGroupJoinName();
    $('group-invite-paste-section').hidden=true;
    $('group-invite-confirm-section').hidden=false;
    $('group-invite-link-error').hidden=true;
    $('group-invite-link-accept').disabled=false;
    $('group-invite-link-dismiss').disabled=false;
    if(!dialog.open)dialog.showModal();
    $('group-invite-link-accept').focus();
  }
  async function checkPendingGroupInvite(){
    if(pendingLinkCheckInFlight||linkInviteBusy||$('group-invite-link-dialog')?.open)return;
    pendingLinkCheckInFlight=true;
    try{
      const invite=await window.seedhost.call('pendingGroupInvite');
      if(validLinkInvite(invite))presentGroupInvite(invite);
    }catch{/* older fixture or unavailable bridge */}
    finally{pendingLinkCheckInFlight=false;}
  }
  $('friends-paste-invite')?.addEventListener('click',()=>openPasteGroupInviteDialog());
  $('group-invite-paste-submit')?.addEventListener('click',async()=>{
    if(linkInviteBusy)return;
    const input=$('group-invite-paste-input')?.value?.trim()||'';
    const err=$('group-invite-link-error');
    if(!input){err.textContent='Paste a SeedHost group invite link or SEEDHOST- code first.';err.hidden=false;return;}
    linkInviteBusy=true;err.hidden=true;$('group-invite-paste-submit').disabled=true;
    try{
      const parsed=await window.seedhost.call('parseGroupInvite',{input});
      if(!validLinkInvite(parsed))throw new Error('That doesn’t look like a valid SeedHost group invite link or code.');
      presentGroupInvite(parsed);
    }catch(e){err.textContent=message(e);err.hidden=false;}
    finally{linkInviteBusy=false;$('group-invite-paste-submit').disabled=false;}
  });
  $('group-invite-paste-input')?.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();$('group-invite-paste-submit')?.click();}});
  $('group-invite-link-dismiss')?.addEventListener('click',()=>{if(!linkInviteBusy)closeLinkInviteDialog(true);});
  $('group-invite-link-close')?.addEventListener('click',()=>{if(!linkInviteBusy)closeLinkInviteDialog(Boolean(activeLinkInvite));});
  $('group-invite-link-dialog')?.addEventListener('cancel',event=>{
    if(linkInviteBusy){event.preventDefault();return;}
    event.preventDefault();
    closeLinkInviteDialog(Boolean(activeLinkInvite));
  });
  $('group-invite-link-accept')?.addEventListener('click',async()=>{
    if(linkInviteBusy||!activeLinkInvite)return;
    const name=$('group-invite-link-name').value.trim();
    const err=$('group-invite-link-error');
    if(!name){err.textContent='Enter a name for yourself in this group.';err.hidden=false;$('group-invite-link-name').focus();return;}
    const invite=activeLinkInvite;
    linkInviteBusy=true;err.hidden=true;
    $('group-invite-link-accept').disabled=true;$('group-invite-link-dismiss').disabled=true;
    const finishLoading=window.seedLoading?.begin('Joining hosting group…');
    try{
      const joined=await window.seedhost.call('acceptGroupInviteLink',{token:invite.token,name});
      const label=validText(invite.world)?invite.world.trim():(validText(joined?.relayName)?joined.relayName:invite.relayName);
      closeLinkInviteDialog(false);
      if($('setup-dialog')?.open)$('setup-dialog').close();
      changed();
      await readGroups(()=>true).catch(()=>{});
      renderFriendLists();
      window.seedSounds?.action('accountAccept');
      window.seedToast?.(`Joined “${label}”! Press Start server on Friends whenever you’re ready to host.`,'success',5500,null);
      window.dispatchEvent(new CustomEvent('seedhost-open-friends-page'));
    }catch(e){
      err.textContent=message(e);err.hidden=false;
    }finally{
      finishLoading?.();
      linkInviteBusy=false;
      if($('group-invite-link-accept'))$('group-invite-link-accept').disabled=false;
      if($('group-invite-link-dismiss'))$('group-invite-link-dismiss').disabled=false;
    }
  });
  $('friend-requests-refresh').addEventListener('click',()=>void refreshLists());
  $('hosting-requests-refresh').addEventListener('click',()=>{void refreshLists();void checkGroups(true);});
  $('hosting-start-group').addEventListener('click',()=>{if($('hosting-start-group').disabled)return;void withOp('hosting-friend-feedback',async current=>{
    const result=await window.seedhost.call('accountStartGroup');
    if(!current())return;
    if(result?.created!==true)throw new Error('The hosting group could not be confirmed. Refresh and check before retrying.');
    const state=await window.seedhost.call('getState');
    if(!current())return;
    if(!state?.relay)throw new Error('The hosting group was not confirmed by this PC. Refresh and check before retrying.');
    syncWorld(state); renderHostingLists(); render(); changed(); window.seedSounds?.action('accountStartGroup');
    $('hosting-friend-feedback').textContent='Your hosting group is ready. Invite a friend to host this server.';
  });});
  $('account-signout').addEventListener('click',()=>{if(working)return;void withOp('account-profile-feedback',async current=>{
    const next=await window.seedhost.call('accountLogout');
    if(!current())return;
    applyStatus(next);
    friendRequests=[];friends=[];hostingRequests=[];
    const state=await window.seedhost.call('getState');
    hasGroup=Boolean(state?.relay); serverName=validText(state?.server?.name)?state.server.name:'';
    renderFriendLists(); render();
  });});
  window.addEventListener('seedhost-account-changed',()=>void update());
  // Sharing → Group opens the same Group settings sheet for the selected world's group, and syncs live group members.
  window.seedAccounts=Object.freeze({
    openGroupSettings:pin=>{if(validPin(pin))void openControlRoute(pin);},
    presentGroupInvite:invite=>presentGroupInvite(invite),
    checkPendingGroupInvite:()=>void checkPendingGroupInvite(),
    syncGroupMembers:(pin,info)=>{
      if(!validPin(pin)||!info||typeof info!=='object')return;
      const members=Array.isArray(info.members)?info.members.filter(validMember):[];
      const prev=groupChecks.get(pin);
      const next={closed:Boolean(info.closed),reachable:info.reachable!==false,members};
      const prevSig=prev?JSON.stringify(prev):null;
      const nextSig=JSON.stringify(next);
      groupChecks.set(pin,next);
      const existing=hostingGroups.find(g=>g.fingerprint===pin);
      if(existing)existing.closed=next.closed;
      if(!next.closed&&next.reachable)pruneGuideInvitesForMembership(pin,members);
      if(prevSig!==nextSig){
        renderGroups();
        renderFriendLists();
        renderGuideGroup();
      }
    },
  });
  window.addEventListener('seedhost-page-changed',()=>{closeAllMenus();if(!$('friends-panel').hidden&&status?.signedIn)void checkGroups();});
  document.addEventListener('click',event=>{if(!event.target?.closest?.('details.card-menu'))closeAllMenus();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape')closeAllMenus();});
  void update().finally(()=>{schedulePoll();void checkPendingGroupInvite();});
  window.addEventListener('focus',()=>{pollSoon();void checkPendingGroupInvite();});window.addEventListener('online',pollSoon);
  // Signup appears after the splash; do not block local use if the directory is not configured.
  const initial=setInterval(()=>{if(!document.body.classList.contains('is-splashing')){clearInterval(initial);void update().finally(()=>void checkPendingGroupInvite());}},500);
})();
