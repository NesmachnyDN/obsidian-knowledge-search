import { getLanguage, ItemView, type WorkspaceLeaf } from 'obsidian';
import { ProviderFailure } from '../ai/contracts';
import { StandaloneError } from '../standalone/contracts';
import type { ScopeSelector } from '../standalone/chat-scope';
import { NativeChatStateMachine } from './chat-native-state';
import { appliedChatScope, manualChatScope } from './chat-native-scope';
import { uiRequest, type CompletedChatTurn, type RetainedChatSessionOwner, type RetainedChatTurnOwner,
  type RetainedChatClassificationDraft, type SearchController } from './controller';
import { settingsLocale } from './settings-i18n';
import type { SearchSettings } from './settings';
import { textElement } from './render';
import { CHAT_STYLE, chatError, scopeDescription, coverageDescription, scopeDetails, classificationDescription, propertyTypeDescription, type Translate } from './chat-presentation';

export const CHAT_VIEW='oks-native-chat';

const code=(error:unknown):string=>error instanceof ProviderFailure||error instanceof StandaloneError?error.code:'NOT_READY';

export class ChatView extends ItemView {
  private readonly state=new NativeChatStateMachine();
  private session?:RetainedChatSessionOwner;
  private owner?:RetainedChatTurnOwner;
  private history:readonly CompletedChatTurn[]=[];
  private unsubscribe?:()=>void;
  private timer?:ReturnType<typeof setTimeout>;
  private disposed=true;
  private sessionRead=false;
  private revision=0;
  private generationId:string|null=null;
  private configKey='';
  private settingsKey='';
  private phase:'idle'|'working'|'retrieved'|'classifying'|'preview'='idle';
  private t:Translate=(en,ru)=>settingsLocale(getLanguage())==='ru'?ru:en;
  private scopeLabel?:HTMLElement;
  private scopePanel?:HTMLDetailsElement;
  private scopeInfo?:HTMLElement;
  private coverage?:HTMLElement;
  private readonly historyCoverage=new Map<string,string>();
  private message?:HTMLElement;
  private work?:HTMLElement;
  private transcript?:HTMLElement;
  private question?:HTMLTextAreaElement;
  private topK?:HTMLInputElement;
  private match?:HTMLSelectElement;
  private send?:HTMLButtonElement;
  private cancel?:HTMLButtonElement;
  private empty?:HTMLElement;
  constructor(leaf:WorkspaceLeaf,private readonly controller:SearchController,
    private readonly settings:()=>SearchSettings,private readonly openSettings:()=>void){super(leaf);}
  getViewType():string{return CHAT_VIEW;}
  getDisplayText():string{return this.t('OKS Chat','Чат OKS');}
  getIcon():string{return 'messages-square';}
  private add<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text='',cls?:string):HTMLElementTagNameMap[K] {
    const el=textElement(parent.ownerDocument,tag,text,cls);parent.appendChild(el);return el;
  }
  private button(parent:HTMLElement,text:string,action:()=>void,guard?:()=>boolean):HTMLButtonElement {
    const el=this.add(parent,'button',text);
    el.onclick=()=>{if(!this.disposed&&this.contentEl.contains(el)&&(!guard||guard()))action();};return el;
  }
  private select(parent:HTMLElement,label:string,options:readonly (readonly [string,string])[]):HTMLSelectElement {
    const select=this.add(parent,'select');select.setAttribute('aria-label',label);
    for(const [value,text] of options){const option=this.add(select,'option',text);option.value=value;}
    return select;
  }
  private input(parent:HTMLElement,label:string,type='text'):HTMLInputElement {
    const input=this.add(parent,'input');input.type=type;input.placeholder=label;input.setAttribute('aria-label',label);return input;
  }
  private tell(text:string):void{if(this.message){this.message.textContent=text;this.message.setAttribute('title','');}}
  private setPhase(phase:typeof this.phase):void{
    this.phase=phase;
    if(this.cancel)this.cancel.hidden=phase==='idle';
    if(this.empty)this.empty.hidden=phase!=='idle';
  }
  private tellError(error:string):void{this.tell(chatError(error,this.t));this.message?.setAttribute('title',error);}
  private field(parent:HTMLElement,label:string):HTMLElement{return this.add(parent,'label',label,'oks-chat-field');}
  private clearWork():void {
    if(this.timer!==undefined)clearTimeout(this.timer);this.timer=undefined;
    for(const input of this.work?.querySelectorAll<HTMLInputElement>('input[type=password]')??[])input.value='';
    this.work?.replaceChildren();if(this.coverage)this.coverage.textContent='';this.setPhase('idle');
  }
  private retireTurn():void {
    this.state.retireTurn();
    for(const checkbox of this.transcript?.querySelectorAll<HTMLInputElement>('input[type=checkbox]')??[])checkbox.checked=false;
    const owner=this.owner;this.owner=undefined;this.clearWork();
    if(owner&&this.session)this.controller.cancelRetainedChatTurn(this.session,owner);
    if(this.sessionRead){
      this.sessionRead=false;
      const session=this.session;this.session=undefined;this.history=[];this.historyCoverage.clear();this.transcript?.replaceChildren();
      if(session)this.controller.closeRetainedChatSession(session);
    }
    if(this.send)this.send.disabled=false;
  }
  private resetSession(clearScope:boolean):void {
    this.retireTurn();
    const session=this.session;this.session=undefined;this.history=[];this.historyCoverage.clear();
    this.transcript?.replaceChildren();
    if(session)this.controller.closeRetainedChatSession(session);
    if(clearScope){this.state.retire();if(this.scopeLabel)this.scopeLabel.textContent=this.t('No scope selected','Область поиска не выбрана');if(this.scopeInfo)this.scopeInfo.replaceChildren();if(this.scopePanel)this.scopePanel.open=true;}
  }
  private fingerprint():string{return JSON.stringify(this.settings().ai.generation);}
  private pin():void {
    this.revision=this.controller.sourceAuthorityRevision();this.generationId=this.controller.status().generationId;this.configKey=this.fingerprint();this.settingsKey=String(this.settings().propertiesEnabled);
  }
  private contextCurrent():boolean {
    return this.generationId===this.controller.status().generationId
      &&this.configKey===this.fingerprint()&&this.settingsKey===String(this.settings().propertiesEnabled)&&this.settings().enabled&&!this.settings().paused;
  }
  private authorityCurrent():boolean {
    return this.controller.sourceAuthorityCurrent(this.revision)&&this.contextCurrent();
  }
  private live(generation:number,session:RetainedChatSessionOwner):boolean {
    return !this.disposed&&this.state.current(generation)&&this.session===session&&this.authorityCurrent();
  }
  private failure(error:unknown):void {this.retireTurn();this.tellError(code(error));}
  applyHostScope(selector:ScopeSelector):void {
    if(this.disposed)return;
    this.apply(()=>selector);
  }
  private apply(make:()=>ScopeSelector):void {
    this.resetSession(true);
    try {
      const {selector}=this.state.select(make());
      this.pin();
      if(this.scopeLabel&&selector)this.scopeLabel.textContent=scopeDescription(selector,this.t);
      if(this.scopeInfo&&selector){
        this.scopeInfo.replaceChildren();
        const identities=scopeDetails(selector);
        if(identities.length){
          const details=this.add(this.scopeInfo,'details');
          this.add(details,'summary',this.t('Selected source paths','Пути выбранных источников'));
          const list=this.add(details,'ul','','oks-chat-scope-details');
          for(const identity of identities)this.add(list,'li',identity);
        }
      }
      if(this.scopePanel)this.scopePanel.open=false;
      this.tell(this.t('Search scope applied.','Область поиска задана.'));
      this.question?.focus();
    }catch(error){this.tellError(code(error));}
  }
  async onOpen():Promise<void> {
    this.cleanup();this.disposed=false;this.pin();
    const root=this.contentEl;root.replaceChildren();root.addClass('oks-search');root.addClass('oks-chat');
    const t=this.t;
    this.add(root,'style',CHAT_STYLE);
    const layout=this.add(root,'div','','oks-chat-layout');
    const header=this.add(layout,'header','','oks-chat-header');
    this.add(header,'h2',this.getDisplayText());
    const headerActions=this.add(header,'div','','oks-chat-actions');
    this.button(headerActions,t('New chat','Новый чат'),()=>{this.resetSession(true);this.question!.value='';kind.value='';clearScopeFields();syncFields();this.tell('');kind.focus();});
    this.button(headerActions,t('Settings','Настройки'),()=>{this.retireTurn();this.openSettings();});
    this.scopePanel=this.add(layout,'details','','oks-chat-panel');this.scopePanel.open=true;
    this.scopeLabel=this.add(this.scopePanel,'summary',t('No scope selected','Область поиска не выбрана'));
    this.scopeInfo=this.add(layout,'section','','oks-chat-scope-info');
    const scopeControls=this.add(this.scopePanel,'section','','oks-chat-scope-form');
    const kind=this.select(this.field(scopeControls,t('Search in','Искать в')),t('Scope','Область'),[['',t('Choose scope','Выберите область')],['vault-wide',t('Entire vault','Вся база знаний')],['files',t('Specific files','Выбранные файлы')],['folder',t('Folder','Папка')],['properties',t('Metadata filters','Фильтры метаданных')],['applied-results',t('Current search results','Текущие результаты поиска')]]);
    const valueField=this.field(scopeControls,'');
    const valueLabel=this.add(valueField,'span');
    const value=this.add(valueField,'textarea');value.rows=2;
    value.setAttribute('aria-label',t('Scope path or property','Путь или свойство'));
    const metadata=this.add(scopeControls,'div','','oks-chat-fields');
    const type=this.select(this.field(metadata,t('Property type','Тип свойства')),t('Property type','Тип свойства'),['string','number','boolean','date','null','list'].map(value=>[value,propertyTypeDescription(value,t)] as const));
    const op=this.select(this.field(metadata,t('Condition','Условие')),t('Property operation','Условие'),[['eq',t('Equals','Равно')],['contains',t('Contains','Содержит')]]);
    const propertyValue=this.input(this.field(metadata,t('Value','Значение')),t('Property value','Значение свойства'));
    const tag=this.input(this.field(metadata,t('Tag','Тег')),t('Tag','Тег'));
    const link=this.input(this.field(metadata,t('Link target','Связанная заметка')),t('Link target','Цель ссылки'));
    const hint=this.add(scopeControls,'p','','oks-chat-hint');
    const syncFields=()=>{
      const k=kind.value;
      valueField.hidden=!['files','folder','properties'].includes(k);
      metadata.hidden=k!=='properties';
      valueLabel.textContent=k==='files'?t('File paths (one per line)','Пути файлов (по одному на строку)'):
        k==='folder'?t('Folder path','Путь к папке'):t('Property name (optional)','Имя свойства (необязательно)');
      value.placeholder=k==='files'?t('Folder/note.md','Папка/заметка.md'):k==='folder'?t('Folder/Subfolder','Папка/Подпапка'):t('project','project');
      hint.textContent=k==='vault-wide'?t('Search all eligible indexed sources. Exclusions remain in effect.','Поиск по всем доступным источникам индекса с учётом исключений.'):
        k==='applied-results'?t('Use the files from the current search results.','Использовать файлы из текущих результатов поиска.'):
        k==='properties'?t('Enter a property, tag or linked note.','Укажите свойство, тег или связанную заметку.'):
        k===''?t('Choose where to search. You can also use the OKS commands in an open note.','Выберите, где искать. Для открытой заметки доступны команды OKS.'):
        t('Use paths relative to the vault.','Укажите пути относительно корня базы знаний.');
    };
    const clearScopeFields=()=>{value.value='';type.value='string';op.value='eq';propertyValue.value='';tag.value='';link.value='';};
    syncFields();
    const updateScope=()=>{this.resetSession(true);this.tell(t('Apply the search scope.','Примените область поиска.'));};
    kind.oninput=()=>{if(!this.disposed&&root.contains(kind)){clearScopeFields();syncFields();updateScope();}};
    for(const input of [value,type,op,propertyValue,tag,link])input.oninput=()=>{if(!this.disposed&&root.contains(input))updateScope();};
    const scopeActions=this.add(scopeControls,'div','','oks-chat-actions');
    this.button(scopeActions,t('Apply scope','Применить область'),()=>this.apply(()=>{
      if(kind.value==='applied-results')return appliedChatScope(this.controller.snapshot().response,this.controller.status().generationId);
      if(kind.value==='properties'&&!this.settings().propertiesEnabled)throw new StandaloneError('CAPABILITY_UNAVAILABLE');
      return manualChatScope(kind.value,value.value,type.value,op.value,propertyValue.value,tag.value,link.value);
    })).addClass('oks-chat-primary');
    const stream=this.add(layout,'section','','oks-chat-stream');
    const empty=this.add(stream,'div','','oks-chat-empty');
    this.empty=empty;
    this.add(empty,'h3',t('Ask your knowledge base','Задайте вопрос базе знаний'));
    this.add(empty,'p',t('Choose sources and find relevant excerpts.','Выберите область поиска и найдите нужные фрагменты документов.'));
    this.transcript=this.add(stream,'section','','oks-chat-history');
    this.work=this.add(stream,'section','','oks-chat-work');
    this.coverage=this.add(layout,'p','','oks-chat-coverage');
    const composer=this.add(layout,'section','','oks-chat-composer');
    this.question=this.add(composer,'textarea','','oks-chat-question');this.question.placeholder=t('Ask a question or enter keywords…','Задайте вопрос или введите ключевые слова…');this.question.setAttribute('aria-label',t('Question','Вопрос'));
    const options=this.add(composer,'details','','oks-chat-options');
    this.add(options,'summary',t('Search options','Параметры поиска'));
    const optionFields=this.add(options,'div','','oks-chat-fields');
    this.topK=this.input(this.field(optionFields,t('Maximum excerpts (1–50)','Максимум фрагментов (1–50)')),t('Maximum excerpts','Максимум фрагментов'),'number');this.topK.min='1';this.topK.max='50';this.topK.value=String(this.settings().topK);
    this.match=this.select(this.field(optionFields,t('Match mode','Режим поиска')),t('Match mode','Режим поиска'),[['terms',t('By keywords','По ключевым словам')],['literal',t('Exact phrase','Точная фраза')]]);
    for(const input of [this.question,this.topK,this.match])input.oninput=()=>{if(!this.disposed&&root.contains(input)){this.retireTurn();this.tell('');}};
    this.message=this.add(composer,'p','','oks-chat-status');this.message.setAttribute('role','status');this.message.setAttribute('aria-live','polite');
    const actions=this.add(composer,'div','','oks-chat-actions');
    this.send=this.button(actions,t('Find sources','Найти источники'),()=>void this.retrieve());this.send.addClass('oks-chat-primary');
    this.cancel=this.button(actions,t('Cancel','Отменить'),()=>{this.retireTurn();this.tell(t('Cancelled','Отменено'));this.question?.focus();});this.cancel.hidden=true;
    this.add(actions,'span',t('Enter — search · Shift+Enter — new line','Enter — поиск · Shift+Enter — новая строка'),'oks-chat-hint');
    this.question.onkeydown=event=>{
      if(this.disposed||!this.contentEl.contains(event.currentTarget as Node))return;
      if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();if(!this.send?.disabled)void this.retrieve();}
      if(event.key==='Escape'){event.preventDefault();this.retireTurn();this.tell(t('Cancelled','Отменено'));}
    };
    this.unsubscribe=this.controller.subscribe(()=>{
      if(this.disposed)return;
      // A lifecycle observer cannot admit source work, but its temporary
      // admission fence must not erase a still-current chat selection.
      if(!this.controller.sourceIdentityCurrent(this.revision)||!this.contextCurrent()){this.resetSession(true);this.pin();this.tell(t('Source or configuration changed. Reapply scope.','Источники или конфигурация изменились. Примените область заново.'));return;}
      if(this.session&&this.history.length)try {
        const ids=this.controller.readRetainedChatHistory(this.session).map(turn=>turn.id);
        if(ids.length!==this.history.length||ids.some((id,i)=>id!==this.history[i]?.id)){
          this.history=[];
          for(const id of this.historyCoverage.keys())if(!ids.includes(id))this.historyCoverage.delete(id);
          this.transcript?.replaceChildren();
          if(this.phase!=='working')this.retireTurn();
        }
      }catch{this.resetSession(true);}
      if(this.owner&&this.session&&this.phase!=='working'&&!this.controller.retainedChatTurnCurrent(this.session,this.owner)){
        this.retireTurn();this.tellError('CANCELLED');
      }
    });
  }
  private async retrieve():Promise<void> {
    if(this.disposed||this.phase!=='idle')return;
    if(!this.authorityCurrent()){this.tellError('NOT_READY');return;}
    const question=this.question!.value;
    let generation=this.state.snapshot().generation;
    try {
      if(!question.trim())throw new StandaloneError('QUERY_INVALID');
      const {requestId,query,limit,matchMode}=uiRequest(question,Number(this.topK!.value),[],this.match!.value==='literal'?'literal':'terms');
      this.session??=this.controller.openRetainedChatSession();
      const session=this.session;
      const begun=this.state.begin();generation=begun.generation;
      const {selector,priorQuestionIds}=begun;
      if(this.coverage)this.coverage.textContent='';
      this.setPhase('working');this.send!.disabled=true;
      this.tell(this.t('Searching sources…','Поиск по источникам…'));
      const turn=this.controller.startRetainedChatTurn(session,selector,{requestId,query,limit,matchMode},priorQuestionIds);
      this.owner=turn.owner;
      this.timer=setTimeout(()=>{
        if(this.state.current(generation)&&this.session===session&&!this.disposed){
          if(!this.authorityCurrent()){this.resetSession(true);this.pin();}else this.retireTurn();
          this.tellError('TIMEOUT');
        }
      },30_000);
      const result=await turn.result;if(!this.live(generation,session))return;
      if(!result.ok){this.retireTurn();this.tellError(result.error);return;}
      const view=await this.controller.readRetainedChatTurn(session,turn.owner);if(!this.live(generation,session))return;
      if(!view.ok){this.retireTurn();this.tellError(view.error);return;}
      const coverage=view.value.scope.coverage;
      if(!view.value.response.hits.length){this.retireTurn();if(this.coverage)this.coverage.textContent=coverageDescription(coverage,0,limit,this.t);this.tellError('INSUFFICIENT_EVIDENCE');return;}
      if(this.coverage)this.coverage.textContent=coverageDescription(coverage,view.value.response.hits.length,limit,this.t);
      this.tell('');
      const work=this.work!;work.replaceChildren();
      this.add(work,'h3',this.t('Found excerpts','Найденные фрагменты'));
      this.add(work,'p',this.t('Query: ','Запрос: ')+question,'oks-chat-hint');
      for(const hit of view.value.response.hits){
        const card=this.add(work,'article','','oks-chat-source');
        this.add(card,'p',hit.sourceId,'oks-chat-source-title');this.add(card,'p',hit.originalExcerpt);
      }
      this.setPhase('retrieved');
      const pref=this.settings().ai.generation;
      if(pref.state!=='configured'||pref.transport!=='local') {
        this.add(work,'p',this.t('AI answers are unavailable with the current settings. You can use the excerpts above.','Ответы ИИ недоступны при текущих настройках. Найденные фрагменты доступны выше.'));return;
      }
      this.add(work,'h3',this.t('Prepare an AI answer','Подготовить ответ ИИ'));
      this.add(work,'p',this.t('Only public or synthetic data may be sent to the local model. Review the data before sending.','Локальной модели разрешено передавать только публичные или синтетические данные. Перед отправкой проверьте содержимое.'),'oks-chat-hint');
      const password=this.input(this.field(work,this.t('Access token for this request','Токен доступа для этого запроса')),this.t('Access token','Токен доступа'),'password');
      password.autocomplete='off';
      password.focus();
      this.button(work,this.t('Review data for AI answer','Проверить данные для ответа ИИ'),()=>{
        if(this.phase!=='retrieved'||!this.live(generation,session))return;
        const token=password.value;password.value='';this.setPhase('working');work.replaceChildren();this.tell(this.t('Preparing data for review…','Подготовка данных к проверке…'));
        void this.classify(generation,session,turn.owner,token);
      },()=>this.live(generation,session)).addClass('oks-chat-primary');
    }catch(error){if(!this.disposed&&this.state.current(generation))this.failure(error);}
  }
  private async classify(generation:number,session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner,token:string):Promise<void> {
    try {
      const stamp=await this.controller.bindRetainedGenerationCredential(session,owner,token);if(!this.live(generation,session))return;
      const draft=this.controller.createRetainedChatClassificationDraft(session,owner,stamp);if(!this.live(generation,session))return;
      this.showDraft(generation,session,owner,draft);
    }catch(error){if(this.live(generation,session))this.failure(error);}
  }
  private showDraft(generation:number,session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner,draft:RetainedChatClassificationDraft):void {
    const work=this.work!,t=this.t;work.replaceChildren();this.setPhase('classifying');this.tell('');
    this.add(work,'h3',t('Check data before sending','Проверьте данные перед отправкой'));
    this.add(work,'p',t('Specify the data category for each item. Private or internal material must not be sent.','Укажите категорию каждого элемента. Внутренние и конфиденциальные материалы передавать нельзя.'),'oks-chat-hint');
    const controls:{id:string;select:HTMLSelectElement}[]=[];
    const item=(id:string,label:string,text:string)=>{
      const card=this.add(work,'article','','oks-chat-source');
      this.add(card,'p',label,'oks-chat-source-title');this.add(card,'pre',text);
      controls.push({id,select:this.select(this.field(card,t('Data category','Категория данных')),t('Classification','Классификация'),[['',t('Choose category','Выберите категорию')],['synthetic',classificationDescription('synthetic',t)],['public',classificationDescription('public',t)],['blocked',classificationDescription('blocked',t)]])});
    };
    item(draft.question.id,t('Current question','Текущий вопрос'),draft.question.text);
    for(const prior of draft.priorQuestions)item(prior.id,t('Selected prior question','Выбранный предыдущий вопрос'),prior.text);
    for(const evidence of draft.evidence)item(evidence.id,evidence.sourceId,evidence.excerpt);
    controls[0]?.select.focus();
    this.button(work,t('Review request','Просмотреть запрос'),()=>{
      if(this.phase!=='classifying'||!this.live(generation,session))return;
      if(controls.some(c=>!c.select.value)){this.tell(t('Choose a category for each item.','Укажите категорию каждого элемента.'));return;}
      this.setPhase('working');let next=draft;
      try {
        for(const c of controls)next=this.controller.attestRetainedChatClassification(session,owner,next,c.id,c.select.value as 'synthetic'|'public'|'blocked');
      }catch(error){if(this.live(generation,session))this.failure(error);return;}
      work.replaceChildren();this.tell(t('Preparing request for review…','Подготовка запроса к просмотру…'));
      void this.prepare(generation,session,owner,next);
    },()=>this.live(generation,session)).addClass('oks-chat-primary');
  }
  private async prepare(generation:number,session:RetainedChatSessionOwner,owner:RetainedChatTurnOwner,draft:RetainedChatClassificationDraft):Promise<void> {
    try {
      const preview=await this.controller.prepareRetainedChatGeneration(session,owner,draft);if(!this.live(generation,session))return;
      const work=this.work!,t=this.t;work.replaceChildren();this.setPhase('preview');this.tell('');
      const heading=this.add(work,'h3',t('Confirm sending to the model','Подтвердите отправку модели'));
      heading.tabIndex=-1;heading.focus();
      this.add(work,'p',t('Nothing has been sent yet. Review the exact request and recipient.','Данные ещё не отправлены. Проверьте содержимое запроса и получателя.'));
      this.add(work,'p',t('Recipient: ','Получатель: ')+preview.config.origin);
      this.add(work,'p',t('Model: ','Модель: ')+preview.config.identity.model+' · '+preview.config.identity.revision);
      const details=this.add(work,'details','','oks-chat-panel');
      this.add(details,'summary',t('Model and request details','Модель и параметры запроса'));

      this.add(details,'p',t('Request size (bytes): ','Размер запроса (байт): ')+preview.inputBytes);
      this.add(details,'p',t('Confirmation expires: ','Подтверждение действительно до: ')+new Date(preview.expiresUnixMs).toLocaleTimeString());
      this.add(details,'p',t('Output token limit: ','Лимит токенов ответа: ')+preview.config.limits.maxOutputTokens);
      this.add(details,'p',t('Input limit (bytes): ','Лимит входных данных (байт): ')+preview.config.limits.maxInputBytes);
      this.add(details,'p',t('Excerpt limit: ','Лимит фрагментов: ')+preview.config.limits.maxCandidates);
      this.add(details,'p',t('Timeout (ms): ','Тайм-аут (мс): ')+preview.config.limits.timeoutMs);
      this.add(details,'p',t('Concurrent requests: ','Одновременных запросов: ')+preview.config.limits.maxConcurrent);
      this.add(details,'p',t('Data category: ','Категория данных: ')+classificationDescription(preview.composedQuestion.classification,t));
      this.add(work,'h3',t('Question sent to the model','Вопрос для модели'));
      this.add(work,'pre',preview.composedQuestion.text);
      this.add(work,'h3',t('Included data','Передаваемые данные'));
      for(const item of [preview.question,...preview.priorQuestions])this.add(work,'p',classificationDescription(item.classification,t)+' — '+item.text);
      for(const item of preview.evidence){this.add(work,'p',item.sourceId+' — '+classificationDescription(item.classification,t));this.add(work,'pre',item.excerpt);}
      this.button(work,t('Send once','Отправить один раз'),()=>{
        if(this.phase!=='preview'||!this.live(generation,session))return;
        const priorIds=new Set(this.history.map(turn=>turn.id));
        this.setPhase('working');work.replaceChildren();this.tell(t('Generating…','Генерация…'));
        void(async()=>{
          try{
            const result=await this.controller.confirmRetainedChatGeneration(session,owner,preview);
            if(!this.live(generation,session))return;
            if(!result.ok){this.retireTurn();this.tellError(result.error);return;}
            this.owner=undefined;
            await this.refreshHistory(generation,session,this.coverage?.textContent??'',priorIds);
            if(this.live(generation,session)){this.retireTurn();this.tell(t('Answer ready.','Ответ готов.'));this.question?.focus();}
          }catch(error){if(this.live(generation,session))this.failure(error);}
        })();
      },()=>this.live(generation,session)).addClass('oks-chat-primary');
    }catch(error){if(this.live(generation,session))this.failure(error);}
  }
  private async refreshHistory(generation:number,session:RetainedChatSessionOwner,coverage:string,priorIds:ReadonlySet<string>):Promise<void> {
    this.sessionRead=true;
    const verified=await this.controller.readVerifiedRetainedChatHistory(session);
    if(!this.live(generation,session))return;
    this.sessionRead=false;
    this.history=[];this.transcript?.replaceChildren();
    if(!verified.ok){this.historyCoverage.clear();this.retireTurn();this.tellError(verified.error);return;}
    this.history=verified.value;
    const ids=new Set(this.history.map(turn=>turn.id));
    for(const id of this.historyCoverage.keys())if(!ids.has(id))this.historyCoverage.delete(id);
    const latest=this.history.filter(turn=>!priorIds.has(turn.id));
    if(latest.length===1&&coverage)this.historyCoverage.set(latest[0]!.id,coverage);
    this.renderHistory(session);
  }
  private renderHistory(session:RetainedChatSessionOwner):void {
    const root=this.transcript!,t=this.t;root.replaceChildren();
    const prior:HTMLInputElement[]=[];
    for(const turn of this.history) {
      const card=this.add(root,'article','','oks-chat-turn');
      this.add(card,'h3',turn.question);
      const coverage=this.historyCoverage.get(turn.id);if(coverage)this.add(card,'p',coverage,'oks-chat-coverage');
      const label=this.add(card,'label',t('Use this question in the next request (max 2)','Учесть вопрос в следующем запросе (не более 2)'));
      const checkbox=this.add(label,'input');checkbox.type='checkbox';checkbox.value=turn.id;prior.push(checkbox);
      checkbox.onchange=()=>{
        if(this.disposed||!root.contains(checkbox)||this.session!==session)return;
        const ids=prior.filter(p=>p.checked).map(p=>p.value);
        if(ids.length>2){checkbox.checked=false;this.tell(t('Maximum two prior questions','Не более двух предыдущих вопросов'));return;}
        this.retireTurn();
        this.state.selectPrior(this.history.map(turn=>turn.id),ids);
        for(const p of prior)p.checked=ids.includes(p.value);
      };
      turn.claims.forEach((claim,claimIndex)=>{
        this.add(card,'p',claim.kind==='quotation'?t('Quotation','Цитата'):t('Inference','Вывод'));
        this.add(card,'p',claim.text);
        claim.citations.forEach((citation,citationIndex)=>this.button(card,citation.sourceId,()=>{
          if(this.phase!=='idle'||!this.authorityCurrent()||this.session!==session)return;
          this.sessionRead=true;this.setPhase('working');this.send!.disabled=true;
          const generation=this.state.snapshot().generation;
          void(async()=>{
            try{
              const result=await this.controller.openRetainedChatCitation(session,turn.id,claimIndex,citationIndex);
              if(!this.live(generation,session))return;
              this.sessionRead=false;this.retireTurn();
              if(!result.ok){this.history=[];this.historyCoverage.clear();root.replaceChildren();this.tellError(result.error);}
            }catch{if(this.live(generation,session))this.failure(new StandaloneError('NAVIGATION_REJECTED'));}
          })();
        },()=>this.session===session&&this.history.some(item=>item.id===turn.id)));
      });
    }
  }
  private cleanup():void {
    this.disposed=true;this.unsubscribe?.();this.unsubscribe=undefined;this.resetSession(true);
    this.contentEl.replaceChildren();
  }
  async onClose():Promise<void>{this.cleanup();}
}
