import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({slots:[],i:0,research:null}));
vi.mock('react',async original=>{
 const real=await original();
 const slot=make=>{const i=h.i++;if(!(i in h.slots))h.slots[i]=make();return h.slots[i];};
 return {...real,useState:init=>{const s=slot(()=>({value:typeof init==='function'?init():init}));return[s.value,next=>{s.value=typeof next==='function'?next(s.value):next;}];},
 useRef:init=>slot(()=>({current:init})),useMemo:fn=>fn(),useCallback:fn=>fn,useEffect:()=>{},useLayoutEffect:()=>{},useSyncExternalStore:(_subscribe,_read,readServer)=>readServer()};
});
vi.mock('./useResearchThread.js',()=>({default:()=>h.research}));
vi.mock('./usePanelPopovers.js',()=>({default:()=>{}}));
import AiPanel from './AiPanel.jsx';
function nodes(node){if(!node||typeof node!=='object')return[];return[node,...[node.props?.children].flat(Infinity).flatMap(nodes)];}
function label(node){if(typeof node==='string')return node;if(!node||typeof node!=='object')return '';return[node?.props?.children].flat(Infinity).map(label).join('');}
const selected={id:'234',subject:'Question subject',source_url:'https://example.gov/answer.pdf'};
const props={selected,tab:'national',featureName:'Parliamentary Question Database',lang:'en'};
const render=()=>{h.i=0;return AiPanel(props);};
afterEach(()=>vi.unstubAllGlobals());
beforeEach(()=>{
 h.slots=[];h.i=0;
 vi.stubGlobal('localStorage',{getItem:()=> 'broad',setItem:()=>{}});
 const chat={id:'c1',attachments:[]};
 h.research={store:{chats:[chat],activeId:'c1',loaded:true},ready:true,loading:false,locked:false,registry:{models:[],roles:[]},choice:{modelId:'',effort:'off'},draft:'Tell me about this document',error:'',viewer:null,messages:[],sources:[],identityVersion:0,
 actions:{send:vi.fn(async()=>{}),attach:vi.fn(async fn=>{chat.attachments.push(...await fn());return true;}),reportError:vi.fn()}};
});
it('F257 the real composer submits Attached when auto-pinning a record under saved Broad focus',async()=>{
 const form=nodes(render()).find(n=>n.type==='form');
 await form.props.onSubmit({preventDefault(){}});
 expect(h.research.actions.send).toHaveBeenCalledOnce();
 expect(h.research.actions.send.mock.calls[0][0]).toMatchObject({focus:'attached',selection:{tier:'national',feature:props.featureName,row:{id:'234'}}});
 expect(h.research.store.chats[0].attachments[0].row_key).toBe('234');
});
it('F257 the real composer preserves Broad chosen explicitly for this current record',async()=>{
 let tree=render();
 nodes(tree).find(n=>n.props?.className==='ai-v2-tool-btn').props.onClick();
 tree=render();
 const broad=nodes(tree).find(n=>n.props?.role==='menuitemradio'&&label(n).includes('Broad'));
 expect(broad).toBeTruthy();broad.props.onClick();
 const form=nodes(render()).find(n=>n.type==='form');
 await form.props.onSubmit({preventDefault(){}});
 expect(h.research.actions.send.mock.calls[0][0].focus).toBe('broad');
});

it('F261 suggestions use the subject of a saved Parliamentary attachment',()=>{
 h.research.store.chats[0].attachments=[{kind:'row',title:'Member Name',feature:props.featureName,preview:{subject:'Flood management'}}];
 const follow=nodes(render()).find(n=>Array.isArray(n.props?.questions));
 expect(follow.props.questions.join(' ')).toContain('Flood management');expect(follow.props.questions.join(' ')).not.toContain('Member Name');
});

// F297: Attached with nothing attached searched no corpus; it searches the whole record (Broad), on any page.
it('F297 Attached with nothing attached sends Broad focus, and says so', async () => {
 vi.stubGlobal('localStorage', { getItem: () => 'attached', setItem: () => {} });
 const send = async (p) => { h.i = 0; const tree = AiPanel(p); const form = nodes(tree).find(n => n.type === 'form'); await form.props.onSubmit({ preventDefault() {} }); };
 await send({ ...props, selected: undefined });
 expect(h.research.actions.send.mock.calls[0][0]).toMatchObject({ focus: 'broad', attachments: [], desk_context: { tier: 'national', feature: props.featureName } });
 h.i = 0;
 expect(label(AiPanel({ ...props, selected: undefined }))).toContain('Nothing is attached, so this question searches the whole record.');
 await send({ ...props, selected: undefined, featureName: undefined, tab: 'home' });
 expect(h.research.actions.send.mock.calls[1][0].focus).toBe('broad');
});

it('F297 Attached stays Attached with an attachment or a selected row; other focuses are unchanged', async () => {
 const { emptyAttachedFocus } = await import('./AiPanel.jsx');
 expect(emptyAttachedFocus('attached', { attachments: 1, selection: false })).toBe('attached');
 expect(emptyAttachedFocus('attached', { attachments: 0, selection: true })).toBe('attached');
 expect(emptyAttachedFocus('desk', { attachments: 0, selection: false })).toBe('desk');
 expect(emptyAttachedFocus('attached', { attachments: 0, selection: false })).toBe('broad');
});

it('F297 a private file chip counts as an attachment, so Attached stays Attached', async () => {
 const { emptyAttachedFocus, requestAttachments } = await import('./AiPanel.jsx');
 const sent = requestAttachments([{ kind: 'private_file', file_id: 'f1', title: 'audit.pdf' }]);
 expect(sent).toHaveLength(1);
 expect(emptyAttachedFocus('attached', { attachments: sent.length, selection: false })).toBe('attached');
});

it('a contextual bill draft needs the Send button even with a hardware keyboard', async () => {
 const tree = AiPanel({ ...props, seed: { billCard: { document_id: 'bill' } } });
 expect(nodes(tree).some(node => node.props?.className?.startsWith('ai-v2-drop'))).toBe(false);
 const textarea = nodes(tree).find(node => node.type === 'textarea');
 const preventDefault = vi.fn();
 for (const extra of [{}, { ctrlKey: true }, { metaKey: true }]) {
  textarea.props.onKeyDown({ key: 'Enter', preventDefault, ...extra });
 }
 expect(preventDefault).not.toHaveBeenCalled();
 expect(textarea.props.enterKeyHint).toBe('enter');
 expect(h.research.actions.send).not.toHaveBeenCalled();
 await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault });
 expect(h.research.actions.send).not.toHaveBeenCalled();
});

it('a full tray leaves the old draft editable and blocks Send until the requested bill is attached', async () => {
 h.research.attachNotice = 'Attachment limit (12): not added: Water Bill';
 h.research.store.chats[0].attachments = [{ id: 'older', kind: 'document', title: 'Unrelated document' }];
 const tree = AiPanel({ ...props, billResearch: true });
 const submit = nodes(tree).find(node => node.props && 'canStop' in node.props);
 expect(submit.props.disabled).toBe(true);
 expect(nodes(tree).find(node => node.type === 'textarea').props.disabled).toBe(false);
 expect(label(tree)).toContain('Attachment limit');
 expect(label(tree)).toContain('Ask AI again');
 await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
 expect(h.research.actions.send).not.toHaveBeenCalled();
});
