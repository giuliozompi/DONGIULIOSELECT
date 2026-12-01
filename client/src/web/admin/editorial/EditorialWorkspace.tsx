import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, ArrowRight, Check, CircleHelp, FilePlus2, Image, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { editorialApi } from '../lib/editorialApi';
import { draftBatchQueryKey, editorialAiApi } from '../lib/editorialAiApi';
import { adminApi } from '../lib/adminApi';
import { CheeseAiDraft, EditorialAiCatalog } from './ai/EditorialAiTools';
import CheeseSectionResearch from './ai/CheeseSectionResearch';
import DraftBatchPanel from './ai/DraftBatchPanel';
import EditorialPhotoUpload from './EditorialPhotoUpload';
import EditorialPhotoSearch from './EditorialPhotoSearch';
import EditorialProductLinks from './EditorialProductLinks';
import CheeseGeoEditor from './CheeseGeoEditor';
import CheeseMilkEditor, { milkCompositionForSave } from './CheeseMilkEditor';
import CheeseEditorialMenu from './CheeseEditorialMenu';
import PublishedCheeseList, { PublishedOriginFilter } from './PublishedCheeseList';
import CheeseBatchAction, { type CheeseBatchSelection } from './CheeseBatchAction';
import { cheeseEditorialStage, type CheeseEditorialStage, type PublishedCheeseFilter } from '@shared/editorial-stages';
import { cheeseMilkText, detectCheeseMilk, resolveCheeseMilk } from '@shared/editorial-cheese-milk';
import MarketMonitor from './market/MarketMonitor';
import {
  cheeseDataSchema, cheeseEditorialBatchLimit, editorialSchemas, pricePerKg,
  type CheeseData, type CheeseEditorialBatchAction, type EditorialEntry, type EditorialKind, type PriceData, type VideoData,
} from '@shared/editorial';
import type { AiField, DraftResult, EditorialAiRun, EditorialSectionField, ResearchPhoto } from '@shared/editorial-ai';

const PAGE_SIZE = cheeseEditorialBatchLimit;
type FormData = any;
const nativeSelectClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

const titles: Record<EditorialKind, string> = { video: 'Видео и материалы', cheese: 'Сырная энциклопедия', price: 'Цены в мире' };
const intros: Record<EditorialKind, string> = {
  video: 'Отдельная редакция: рецепты, интервью, обзоры и места. «Готово» означает внутреннюю готовность, а не публикацию.',
  cheese: 'Энциклопедия происхождения сыров: источники проверяет редактор, географию происхождения не смешиваем с местом производства.',
  price: 'Наблюдения за международными ценами. Эти данные не меняют цены и ассортимент каталога.',
};
const EMPTY_VIDEO: VideoData = { title: '', description: '', status: 'draft', sortOrder: 0, url: '', cover: '', category: 'recipe', cheeseIds: [] };
const EMPTY_CHEESE: CheeseData = { title: '', nameOriginal: '', description: '', status: 'draft', sortOrder: 0, photos: [], country: '', region: '', latitude: null, longitude: null, history: '', characteristics: '', culinaryUses: '', productionCountry: '', sources: [], productIds: [], videoIds: [], externalVideoUrls: [], productionPoints: [] };
const EMPTY_PRICE: FormData = { cheeseId: '', sourceType: 'internet', price: 0, currency: 'EUR', country: '', store: '', sourceUrl: '', observedOn: new Date().toISOString().slice(0, 10), packageQuantity: 1, packageUnit: 'kg', offerConditions: '', notes: '' };

function fresh(kind: EditorialKind): FormData {
  if (kind === 'video') return { ...EMPTY_VIDEO, cheeseIds: [] };
  if (kind === 'cheese') return { ...EMPTY_CHEESE, photos: [], sources: [], productIds: [], videoIds: [], externalVideoUrls: [] };
  return { ...EMPTY_PRICE };
}

function isRevisionConflict(error: unknown) {
  const e = error as { status?: number; message?: string };
  return /revision|stale|version|concurrent|устарел|ревиз|изменена другим/i.test(e?.message || '');
}
function errorText(error: unknown) {
  const e = error as { message?: string };
  if (isRevisionConflict(error)) return e?.message || 'Запись изменилась. Обновите список и откройте её заново.';
  return e?.message || 'Не удалось выполнить операцию. Попробуйте ещё раз.';
}
function dateLabel(value: string) {
  return new Date(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
}
function statusLabel(entry: EditorialEntry) {
  if (entry.kind === 'price') return entry.moderation === 'approved' ? 'Одобрено' : entry.moderation === 'rejected' ? 'Отклонено' : 'На проверке';
  if (entry.kind === 'cheese') {
    const state = (entry.data as CheeseData).status as string;
    const label = state === 'ready' ? 'Одобрена' : state === 'pending_review' ? 'Ожидает подтверждения' : 'В редакции';
    return entry.publication
      ? entry.publication.publishedRevision === entry.revision ? 'Опубликована' : `Опубликована · текущая версия: ${label.toLocaleLowerCase('ru')}`
      : label;
  }
  if (entry.publication) return entry.publication.publishedRevision === entry.revision ? 'Опубликовано' : 'Опубликовано · изменения не опубликованы';
  return (entry.data as VideoData | CheeseData).status === 'ready' ? 'Готово · не опубликовано' : 'Черновик';
}
function entryName(entry: EditorialEntry) {
  return (entry.data as FormData).title || 'Без названия';
}
function cheeseNameOriginal(entry: EditorialEntry) {
  return entry.kind === 'cheese' ? (entry.data as CheeseData).nameOriginal : '';
}
function missingCheeseReadyRequirements(data: CheeseData) {
  const missing: string[] = [];
  const sources = Array.isArray(data.sources) ? data.sources : String(data.sources ?? '').split(/\r?\n/);
  const photos = Array.isArray(data.photos) ? data.photos : String(data.photos ?? '').split(/\r?\n/);
  if (!data.title.trim()) missing.push('Название');
  if (!data.country.trim()) missing.push('Страна происхождения');
  if (!data.history.trim()) missing.push('История');
  if (!data.characteristics.trim()) missing.push('Характеристики');
  if (!data.culinaryUses.trim()) missing.push('Кулинарное использование');
  if (!sources.some(value => value.trim())) missing.push('Источники');
  if (!photos.some(value => value.trim())) missing.push('Фотография (загрузите файл или укажите URL)');
  if (data.latitude === null || data.longitude === null) missing.push('Обе координаты происхождения');
  return missing;
}

export default function EditorialWorkspace({ kind }: { kind: EditorialKind }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [page, setPage] = useState(0);
  const [cheeseStage, setCheeseStage] = useState<CheeseEditorialStage>('drafts');
  const [publishedOrigin, setPublishedOrigin] = useState<PublishedCheeseFilter>({});
  const [batchSelection, setBatchSelection] = useState<Record<string, number>>({});
  const [batchReview, setBatchReview] = useState<{ action: CheeseEditorialBatchAction; items: CheeseBatchSelection[] } | null>(null);
  const [dialog, setDialog] = useState(false);
  const [editing, setEditing] = useState<EditorialEntry | null>(null);
  const [form, setForm] = useState<FormData>(() => fresh(kind));
  const [productionCountryEdited, setProductionCountryEdited] = useState(false);
  const [publishOnSave, setPublishOnSave] = useState(false);
  const [moderationTarget, setModerationTarget] = useState<EditorialEntry | null>(null);
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [moderationNote, setModerationNote] = useState('');
  const [validation, setValidation] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [rawLines, setRawLines] = useState<Record<string, string>>({});
  const [aiProposal, setAiProposal] = useState<{ run: EditorialAiRun; draft: DraftResult; selectedOriginId: string; selectedPhotoIds: string[]; photoRightsConfirmed: boolean; operatorConfirmed: boolean } | null>(null);
  const [editorAiBusy, setEditorAiBusy] = useState(false);
  const editorAiBusyRef = useRef(false);
  const requestLock = useRef(false);
  const photoUploadLock = useRef(false);
  const [requestBusy, setRequestBusy] = useState(false);
  const workspaceMounted = useRef(false);
  const currentKindRef = useRef(kind);
  const editorDialogRef = useRef(false);
  const editorSessionRef = useRef(0);
  const photoEditorRef = useRef<HTMLElement>(null);
  const formRef = useRef(form);
  formRef.current = form;
  currentKindRef.current = kind;
  useEffect(() => {
    workspaceMounted.current = true;
    return () => { workspaceMounted.current = false; };
  }, []);

  const stage = kind === 'cheese' ? cheeseStage : undefined;
  const origin = stage === 'published' ? publishedOrigin : {};
  const listKey = ['/web-api/admin/editorial', kind, page, PAGE_SIZE, stage ?? 'all', origin.originCountry ?? null, origin.originRegion ?? null];
  const listQuery = useQuery({
    queryKey: listKey,
    queryFn: () => editorialApi.list(kind, page * PAGE_SIZE, PAGE_SIZE, stage, origin),
  });
  function selectCheeseStage(value: CheeseEditorialStage) {
    setBatchSelection({});
    setBatchReview(null);
    setCheeseStage(value);
    setPublishedOrigin({});
    setPage(0);
  }
  function selectPublishedOrigin(value: PublishedCheeseFilter) {
    setPublishedOrigin(value);
    setPage(0);
  }
  function showSavedEntry(saved: EditorialEntry, publishedNow = false) {
    if (saved.kind !== 'cheese') return;
    if (publishedNow) {
      // Continue with the preparation queue, without resetting a valid page.
      if (cheeseStage !== 'drafts') selectCheeseStage('drafts');
    } else if (cheeseStage !== 'published' || cheeseEditorialStage(saved) !== 'published')
      selectCheeseStage(cheeseEditorialStage(saved));
  }
  const linkedEntryId = new URLSearchParams(window.location.search).get('entry');
  const linkedPriceQuery = useQuery({
    queryKey: ['/web-api/admin/editorial', 'linked-price-entry', linkedEntryId],
    queryFn: () => editorialApi.all('price'),
    enabled: kind === 'price' && Boolean(linkedEntryId),
  });
  const cheeseQuery = useQuery({
    queryKey: ['/web-api/admin/editorial', 'all', 'cheese'],
    queryFn: () => editorialApi.all('cheese'),
    enabled: kind === 'video' || kind === 'price' || Boolean(new URLSearchParams(window.location.search).get('entry')),
  });
  const videoQuery = useQuery({
    queryKey: ['/web-api/admin/editorial', 'all', 'video'],
    queryFn: () => editorialApi.all('video'),
    enabled: kind === 'cheese',
  });
  const productsQuery = useQuery({
    queryKey: ['/web-api/admin/products'],
    queryFn: () => adminApi.getProducts(),
    enabled: kind === 'cheese',
  });

  const invalidateEditorial = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['/web-api/admin/editorial'] }),
      ...(kind === 'cheese' ? [qc.invalidateQueries({ queryKey: draftBatchQueryKey })] : []),
    ]);
  };
  function handleAiEntryApplied(saved?: EditorialEntry, options?: { openEditor: true }) {
    if (!workspaceMounted.current || currentKindRef.current !== 'cheese') return;
    if (saved) showSavedEntry(saved);
    if (saved) {
      qc.setQueriesData({ queryKey: ['/web-api/admin/editorial'] }, (cached: any) => {
        const replaceCurrent = (items: EditorialEntry[]) => items.map(item =>
          item.id === saved.id && saved.revision >= item.revision ? saved : item,
        );
        if (Array.isArray(cached)) return replaceCurrent(cached);
        if (cached && Array.isArray(cached.items)) return { ...cached, items: replaceCurrent(cached.items) };
        return cached;
      });
    }
    void invalidateEditorial();
    if (options?.openEditor && saved?.kind === 'cheese') {
      toast({
        title: 'Предложенные данные сохранены',
        description: (saved.data as CheeseData).status === 'pending_review'
          ? 'Статья ожидает подтверждения. Публикации не было.'
          : 'Используется сохранённая версия статьи. Публикации не было.',
      });
      if (!editorDialogRef.current) openEdit(saved);
    }
  }
  const createMutation = useMutation({
    mutationFn: ({ data, publish }: { data: FormData; publish: boolean }) => editorialApi.create(kind, data, publish),
    onSuccess: async (saved, variables) => { showSavedEntry(saved, variables.publish); await invalidateEditorial(); closeDialog(true); toast({ title: variables.publish ? 'Статья сохранена и опубликована' : 'Запись создана' }); },
  });
  const updateMutation = useMutation({
    mutationFn: ({ entry, data, publish }: { entry: EditorialEntry; data: FormData; publish: boolean }) => editorialApi.update(entry, data, publish),
    onSuccess: async (saved, variables) => { showSavedEntry(saved, variables.publish); await invalidateEditorial(); closeDialog(true); toast({ title: variables.publish ? 'Статья сохранена и опубликована' : kind === 'price' ? 'Цена обновлена и отправлена на повторную проверку' : 'Изменения сохранены' }); },
  });
  const deleteMutation = useMutation({
    mutationFn: (entry: EditorialEntry) => editorialApi.remove(entry),
    onSuccess: async () => {
      if (listQuery.data?.items.length === 1 && page > 0) setPage(current => current - 1);
      await invalidateEditorial();
      toast({ title: 'Запись удалена' });
    },
  });
  const moderateMutation = useMutation({
    mutationFn: ({ entry, value, note }: { entry: EditorialEntry; value: 'approved' | 'rejected'; note: string }) => editorialApi.moderate(entry, value, note),
    onSuccess: async () => { await invalidateEditorial(); setModerationTarget(null); setModerationNote(''); toast({ title: decision === 'approved' ? 'Цена одобрена' : 'Цена отклонена' }); },
  });
  const publishMutation = useMutation({
    mutationFn: (entry: EditorialEntry) => editorialApi.publish(entry),
    onSuccess: async saved => { showSavedEntry(saved, true); await invalidateEditorial(); toast({ title: 'Материал опубликован' }); },
  });
  const batchMutation = useMutation({
    mutationFn: async ({ action, entries }: { action: CheeseEditorialBatchAction; entries: Pick<EditorialEntry, 'id' | 'revision'>[] }) =>
      action === 'approve' ? (await editorialApi.approveDraftCheeses(entries)).approvedCount
        : (await editorialApi.publishApprovedCheeses(entries)).publishedCount,
    onSuccess: async (count, { action }) => {
      setBatchReview(null);
      if (action === 'publish') selectCheeseStage('drafts');
      else setBatchSelection({});
      await invalidateEditorial();
      toast(action === 'approve' ? { title: `Одобрено статей: ${count}`, description: 'Статьи не опубликованы.' }
        : { title: `Опубликовано статей: ${count}` });
    },
  });
  const unpublishMutation = useMutation({
    mutationFn: (entry: EditorialEntry) => editorialApi.unpublish(entry),
    onSuccess: async saved => { showSavedEntry(saved); await invalidateEditorial(); toast({ title: 'Материал снят с публикации' }); },
  });
  const saving = requestBusy || createMutation.isPending || updateMutation.isPending || uploading || editorAiBusy;
  const entries = listQuery.data?.items || [];
  const total = listQuery.data?.total || 0;
  const batchAction = stage === 'drafts' ? 'approve' : stage === 'approved' ? 'publish' : undefined;
  const eligibleCheeses = useMemo(() => {
    if (!batchAction || listQuery.isError) return [];
    return (listQuery.data?.items || []).filter(item => item.kind === 'cheese' && !item.publication && (
      batchAction === 'publish' ? cheeseEditorialStage(item) === 'approved'
        : ((item.data as CheeseData).status === 'draft' || (item.data as CheeseData).status === 'pending_review') &&
          cheeseDataSchema.safeParse({ ...item.data, status: 'ready' }).success
    ));
  }, [batchAction, listQuery.data, listQuery.isError]);
  const eligibleCheeseIds = useMemo(() => new Set(eligibleCheeses.map(item => item.id)), [eligibleCheeses]);
  const selectedCheeses = eligibleCheeses.filter(item => batchSelection[item.id] === item.revision);
  const batchErrorStatus = (batchMutation.error as { status?: number } | null)?.status;
  const batchStale = batchErrorStatus === 404 || batchErrorStatus === 409 ||
    Boolean(batchReview && (batchReview.action !== batchAction ||
      batchReview.items.some(item => !selectedCheeses.some(selected => selected.id === item.id && selected.revision === item.revision))));
  useEffect(() => {
    if (!stage || !listQuery.isSuccess || listQuery.isFetching) return;
    const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
    if (page > lastPage) {
      setBatchSelection({});
      setPage(lastPage);
    }
  }, [stage, page, total, listQuery.isSuccess, listQuery.isFetching]);
  const cheeses = cheeseQuery.data || [];
  const openedLinkedEntry = useRef(false);
  const linkedEntry = linkedEntryId;
  useEffect(() => {
    if (!linkedEntry || openedLinkedEntry.current) return;
    if (kind === 'cheese' && cheeseQuery.data) {
      const target = cheeseQuery.data.find(value => value.id === linkedEntry);
      if (target) { openedLinkedEntry.current = true; openEdit(target); }
    }
    if (kind === 'price' && (linkedPriceQuery.data || listQuery.data)) {
      const target = (linkedPriceQuery.data || listQuery.data?.items || []).find(value => value.id === linkedEntry);
      if (target) {
        openedLinkedEntry.current = true;
        if (target.moderation === 'pending') {
          setModerationTarget(target);
          setModerationNote('');
          setDecision('approved');
        } else {
          window.requestAnimationFrame(() => document.getElementById(`entry-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        }
      }
    }
  }, [kind, linkedEntry, cheeseQuery.data, listQuery.data, linkedPriceQuery.data]);
  const videos = videoQuery.data || [];
  const products = productsQuery.data || [];
  const relationLoading = cheeseQuery.isLoading || videoQuery.isLoading || productsQuery.isLoading;
  const busyError = createMutation.error || updateMutation.error || deleteMutation.error || moderateMutation.error || publishMutation.error || unpublishMutation.error;

  function openCreate() {
    if (requestLock.current || photoUploadLock.current) return;
    createMutation.reset();
    updateMutation.reset();
    deleteMutation.reset();
    setEditing(null);
    setForm(fresh(kind));
    setProductionCountryEdited(false);
    setPublishOnSave(false);
    setRawLines({});
    setValidation([]);
    setAiProposal(null);
    editorSessionRef.current += 1;
    editorDialogRef.current = true;
    setDialog(true);
  }
  function openEdit(entry: EditorialEntry) {
    if (requestLock.current || photoUploadLock.current) return;
    createMutation.reset();
    updateMutation.reset();
    deleteMutation.reset();
    setEditing(entry);
    setForm(JSON.parse(JSON.stringify(entry.data)) as FormData);
    setProductionCountryEdited(false);
    setPublishOnSave(false);
    setRawLines({});
    setValidation([]);
    setAiProposal(null);
    editorSessionRef.current += 1;
    editorDialogRef.current = true;
    setDialog(true);
  }
  function openAiProposal(entry: EditorialEntry, run: EditorialAiRun, draft: DraftResult) {
    if (!workspaceMounted.current || currentKindRef.current !== 'cheese' || editorDialogRef.current) return false;
    setPublishOnSave(false);
    const latestItems = qc.getQueriesData({ queryKey: ['/web-api/admin/editorial'] })
      .flatMap(([, data]: any) => Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []);
    const latest = latestItems.filter((item: EditorialEntry) => item.id === entry.id)
      .sort((left: EditorialEntry, right: EditorialEntry) => right.revision - left.revision)[0] as EditorialEntry | undefined;
    if (latest && latest.revision > entry.revision) return false;
    const base = JSON.parse(JSON.stringify(latest?.revision === entry.revision ? latest : entry)) as EditorialEntry;
    const data = base.data as CheeseData;
    const fields: Partial<Record<AiField, keyof CheeseData>> = {
      title: 'title', description: 'description', country: 'country', region: 'region',
      history: 'history', characteristics: 'characteristics', culinaryUses: 'culinaryUses',
    };
    const proposed = { ...data, status: 'pending_review' as const, sources: Array.from(new Set([
      ...(data.sources || []), ...(draft.sources || []).map(source => source.url),
    ])) };
    Object.entries(fields).forEach(([key, prop]) => {
      const value = draft.fields[key as AiField];
      if (typeof value === 'string' && value.trim()) (proposed as any)[prop] = value;
    });
    setEditing(base);
    setForm(proposed);
    setProductionCountryEdited(false);
    setRawLines({});
    setValidation([]);
    setAiProposal({ run, draft, selectedOriginId: '', selectedPhotoIds: [], photoRightsConfirmed: false, operatorConfirmed: false });
    editorSessionRef.current += 1;
    editorDialogRef.current = true;
    setDialog(true);
    toast({ title: 'Черновик готов к редакторской проверке', description: 'Предложение открыто без автоматической публикации. Проверьте факты и сохраните изменения.' });
    return true;
  }
  function handleAiProposalUpdated(saved?: EditorialEntry, options?: { openEditor: true }) {
    if (!saved || !options?.openEditor || !editorDialogRef.current || editing?.id !== saved.id || dirty) return;
    setEditing(saved);
    setForm(JSON.parse(JSON.stringify(saved.data)) as FormData);
    setProductionCountryEdited(false);
    setPublishOnSave(false);
    setAiProposal(null);
    void invalidateEditorial();
  }
  const updateEditorialIdentity = useCallback(async (
    entry: EditorialEntry,
    identity: Pick<CheeseData, 'title' | 'nameOriginal' | 'country' | 'region'>,
  ): Promise<EditorialEntry> => {
    if (requestLock.current || entry.kind !== 'cheese') throw new Error('Дождитесь завершения предыдущего действия.');
    const matches = qc.getQueriesData({ queryKey: ['/web-api/admin/editorial'] })
      .flatMap(([, data]: any) => Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [])
      .filter((item: EditorialEntry) => item.id === entry.id);
    const latest = matches.sort((left: EditorialEntry, right: EditorialEntry) => right.revision - left.revision)[0] as EditorialEntry | undefined;
    if (latest && latest.revision !== entry.revision) throw new Error('Запись уже изменилась. Обновите список и откройте её заново.');
    const parsed = editorialSchemas.cheese.safeParse({ ...(entry.data as CheeseData), ...identity });
    if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join(' · '));
    requestLock.current = true;
    setRequestBusy(true);
    try {
      const saved = await editorialApi.update(entry, parsed.data);
      handleAiEntryApplied(saved);
      return saved;
    } finally {
      requestLock.current = false;
      setRequestBusy(false);
    }
  }, [qc]);
  const onEditorAiBusyChange = useCallback((busy: boolean) => {
    editorAiBusyRef.current = busy;
    setEditorAiBusy(busy);
  }, []);
  function closeDialog(force = false) {
    if (!force && (saving || requestLock.current || photoUploadLock.current)) return;
    if (!force && dirty && !window.confirm('Есть несохранённые изменения. Закрыть без сохранения?')) return;
    editorSessionRef.current += 1;
    if (force) {
      photoUploadLock.current = false;
      setUploading(false);
    }
    setDialog(false);
    editorDialogRef.current = false;
    setEditing(null);
    setPublishOnSave(false);
    setValidation([]);
    setAiProposal(null);
  }
  const dirty = useMemo(() => publishOnSave || (editing ? JSON.stringify(form) !== JSON.stringify(editing.data) : JSON.stringify(form) !== JSON.stringify(fresh(kind))), [editing, form, kind, publishOnSave]);
  function set<K extends keyof FormData>(key: K, value: FormData[K]) {
    setForm((current: FormData) => ({ ...current, [key]: value } as FormData));
  }
  async function submit() {
    if (requestLock.current || photoUploadLock.current || editorAiBusyRef.current) return;
    const schema = editorialSchemas[kind];
    const candidate = { ...form };
    if (kind === 'cheese') {
      candidate.productionCountry = productionCountry.trim() || candidate.country;
      candidate.milkComposition = milkCompositionForSave(candidate.milkComposition);
    }
    for (const key of ['photos', 'sources', 'externalVideoUrls'] as const) {
      if (typeof candidate[key] === 'string') candidate[key] = candidate[key].split('\n').map((line: string) => line.trim()).filter(Boolean);
    }
    const result = schema.safeParse(candidate);
    if (!result.success) {
      setValidation(result.error.issues.map(issue => issue.message));
      return;
    }
    setValidation([]);
    requestLock.current = true;
    setRequestBusy(true);
    const request = (async () => {
      let target = editing;
      let candidate = result.data as FormData;
      const publish = kind === 'cheese' && publishOnSave;
      if (target && kind === 'cheese' && aiProposal) {
        if (!aiProposal.operatorConfirmed) {
          setValidation(['Подтвердите, что вы проверили предложенный текст и географию.']);
          return;
        }
        if (aiProposal.selectedPhotoIds.length > 0 && !aiProposal.photoRightsConfirmed) {
          setValidation(['Подтвердите права на каждую выбранную фотографию перед переносом в статью.']);
          return;
        }
        const photoIds = aiProposal.selectedPhotoIds;
        const originCandidate = aiProposal.draft.origin?.candidates.find(item => item.id === aiProposal.selectedOriginId);
        try {
          const applied = await editorialAiApi.apply(
            aiProposal.run,
            target,
            Object.keys(aiProposal.draft.fields).filter(key => ['title', 'description', 'country', 'region', 'history', 'characteristics', 'culinaryUses'].includes(key) && aiProposal.draft.fields[key as AiField]?.trim()) as AiField[],
            undefined,
            photoIds.length ? { photoIds, photoRightsConfirmed: true } : undefined,
            originCandidate && aiProposal.draft.origin ? { lookupId: aiProposal.draft.origin.lookupId, candidateId: originCandidate.id } : undefined,
            { ...candidate, status: 'pending_review' } as CheeseData,
          );
          handleAiEntryApplied(applied);
          closeDialog(true);
          toast({ title: 'Изменения сохранены', description: 'Статья ожидает подтверждения. Публикации не было.' });
          return;
        } catch (error) {
          setValidation([errorText(error)]);
          if (isRevisionConflict(error)) void listQuery.refetch();
          return;
        }
      }
      if (target) await updateMutation.mutateAsync({ entry: target, data: candidate, publish });
      else await createMutation.mutateAsync({ data: candidate, publish });
    })();
    void request.catch(() => undefined).finally(() => {
      requestLock.current = false;
      setRequestBusy(false);
    });
  }
  function saveButton(position: 'top' | 'bottom') {
    return <Button type="button" data-testid={`button-editorial-save-${position}`}
      disabled={saving || relationLoading || Boolean(aiProposal && !aiProposal.operatorConfirmed) || Boolean(aiProposal?.selectedPhotoIds.length && !aiProposal.photoRightsConfirmed)}
      onClick={() => { void submit(); }} className="bg-[#315647] hover:bg-[#244537]">
      {saving ? 'Сохранение…' : kind === 'cheese' && publishOnSave ? 'Сохранить и опубликовать' : editing ? 'Сохранить изменения' : 'Создать запись'}
    </Button>;
  }
  async function uploadCover(file?: File) {
    if (!file || kind !== 'video') return;
    setUploading(true);
    try {
      const uploaded = await adminApi.uploadImage(file);
      set('cover' as keyof FormData, uploaded.path as FormData[keyof FormData]);
      toast({ title: 'Обложка загружена' });
    } catch (error) {
      toast({ title: 'Ошибка загрузки', description: errorText(error), variant: 'destructive' });
    } finally { setUploading(false); }
  }
  async function deleteEntry(entry: EditorialEntry, label = entryName(entry)) {
    if (requestLock.current || !window.confirm(`Удалить «${label}»? Это действие нельзя отменить.`)) return;
    deleteMutation.reset();
    requestLock.current = true;
    setRequestBusy(true);
    try {
      await deleteMutation.mutateAsync(entry);
      if (editorDialogRef.current && editing?.id === entry.id) closeDialog(true);
    }
    catch { /* mutation error is shown in the workspace alert */ }
    finally { requestLock.current = false; setRequestBusy(false); }
  }
  async function saveModeration() {
    if (!moderationTarget || !moderationNote.trim() || requestLock.current) return;
    requestLock.current = true;
    setRequestBusy(true);
    try {
      await moderateMutation.mutateAsync({ entry: moderationTarget, value: decision, note: moderationNote.trim() });
    } catch { /* mutation error is shown in the moderation dialog */ }
    finally { requestLock.current = false; setRequestBusy(false); }
  }
  async function changePublication(entry: EditorialEntry, action: 'publish' | 'unpublish') {
    if (requestLock.current) return;
    const title = entryName(entry);
    const question = action === 'publish'
      ? `Опубликовать «${title}»?${entry.publication ? ' Текущая публичная версия будет заменена.' : ''}`
      : `Снять «${title}» с публикации?`;
    if (!window.confirm(question)) return;
    publishMutation.reset();
    unpublishMutation.reset();
    requestLock.current = true;
    setRequestBusy(true);
    try {
      if (action === 'publish') await publishMutation.mutateAsync(entry);
      else await unpublishMutation.mutateAsync(entry);
      if (editorDialogRef.current && editing?.id === entry.id) closeDialog(true);
    } catch { /* mutation error is shown in the workspace alert */ }
    finally { requestLock.current = false; setRequestBusy(false); }
  }
  function openBatchReview() {
    if (requestLock.current || !batchAction || !selectedCheeses.length) return;
    batchMutation.reset();
    setBatchReview({ action: batchAction, items: selectedCheeses.map(({ id, revision, data }) =>
      ({ id, revision, title: (data as CheeseData).title })) });
  }
  async function confirmBatch() {
    if (requestLock.current || !batchReview || batchStale) return;
    requestLock.current = true;
    setRequestBusy(true);
    try {
      await batchMutation.mutateAsync({ action: batchReview.action, entries: batchReview.items.map(({ id, revision }) => ({ id, revision })) });
    }
    catch { /* Keep the confirmation open and show the server error. */ }
    finally { requestLock.current = false; setRequestBusy(false); }
  }
  function refreshBatchList() {
    if (requestLock.current) return;
    setBatchReview(null);
    setBatchSelection({});
    void listQuery.refetch();
  }
  function navigatePage(delta: number) {
    setBatchSelection({});
    setPage(p => Math.max(0, p + delta));
  }
  function updateListError(error: unknown) {
    toast({ title: 'Ошибка', description: errorText(error), variant: 'destructive' });
  }
  const toggleId = (key: 'cheeseIds' | 'videoIds' | 'productIds', id: string) => {
    const current = ((form as any)[key] || []) as string[];
    set(key as keyof FormData, (current.includes(id) ? current.filter(item => item !== id) : [...current, id]) as FormData[keyof FormData]);
  };
  const setLines = (key: 'photos' | 'sources' | 'externalVideoUrls', value: string) => {
    setRawLines(current => ({ ...current, [key]: value }));
    set(key, value);
  };
  const sourceLines = (value: unknown): string[] =>
    (Array.isArray(value) ? value : String(value ?? '').split(/\r?\n/)).map(line => String(line).trim()).filter(Boolean);
  function integrateSection(field: EditorialSectionField, base: string, merged: string, cited: string[], sessionKey: number) {
    if (!editorDialogRef.current || editorSessionRef.current !== sessionKey || requestLock.current || photoUploadLock.current || editorAiBusyRef.current)
      return 'Дождитесь завершения текущего действия.';
    if (String(formRef.current[field] ?? '') !== base)
      return 'Текст раздела изменился. Запустите поиск заново.';
    const sources = Array.from(new Set([...sourceLines(formRef.current.sources), ...cited]));
    if (sources.length > 30) return 'В статье может быть не более 30 источников. Проверьте список источников.';
    const next = { ...formRef.current, [field]: merged, sources };
    formRef.current = next;
    setForm(next);
    setRawLines(current => ({ ...current, sources: sources.join('\n') }));
    toast({ title: 'Дополнение добавлено', description: 'Проверьте текст и сохраните статью.' });
  }
  function setDraftPhotos(nextPhotos: string[], sessionKey: number) {
    if (!editorDialogRef.current || editorSessionRef.current !== sessionKey) return;
    const next = { ...formRef.current, photos: nextPhotos };
    formRef.current = next;
    setForm(next);
    setRawLines(current => ({ ...current, photos: nextPhotos.join('\n') }));
  }
  function appendUploadedPhotos(paths: string[], sessionKey: number) {
    if (!editorDialogRef.current || editorSessionRef.current !== sessionKey) return;
    const currentPhotos = formRef.current.photos;
    const existing = (Array.isArray(currentPhotos) ? currentPhotos : String(currentPhotos ?? '').split(/\r?\n/))
      .filter((photo: string) => photo.trim());
    setDraftPhotos([...existing, ...paths], sessionKey);
  }
  function appendSearchedPhotos(selected: ResearchPhoto[], sessionKey: number) {
    if (!editorDialogRef.current || editorSessionRef.current !== sessionKey || requestLock.current || photoUploadLock.current || editorAiBusyRef.current)
      return 'Сейчас нельзя изменить фотографии. Дождитесь завершения операции.';
    const lines = (value: unknown): string[] =>
      (Array.isArray(value) ? value : String(value ?? '').split(/\r?\n/)).map(line => String(line).trim()).filter(Boolean);
    const existing = lines(formRef.current.photos);
    const added = selected.filter(photo => !existing.includes(photo.imageUrl));
    const photos = Array.from(new Set([...existing, ...added.map(photo => photo.imageUrl)]));
    const sources = Array.from(new Set([...lines(formRef.current.sources), ...added.map(photo => photo.sourceUrl)]));
    if (!added.length) return 'Выбранные фотографии уже есть в статье.';
    if (photos.length > 12) return 'В статье может быть не более 12 фотографий.';
    if (sources.length > 30) return 'Не удалось добавить фото: в статье может быть не более 30 источников.';
    const next = { ...formRef.current, photos, sources };
    formRef.current = next;
    setForm(next);
    setRawLines(current => ({ ...current, photos: photos.join('\n'), sources: sources.join('\n') }));
  }
  function setPhotoUploading(busy: boolean, sessionKey: number) {
    if (!editorDialogRef.current || editorSessionRef.current !== sessionKey) return false;
    if (busy) {
      if (requestLock.current || editorAiBusyRef.current || photoUploadLock.current) return false;
      photoUploadLock.current = true;
      if (workspaceMounted.current) setUploading(true);
      return true;
    }
    if (!photoUploadLock.current) return false;
    photoUploadLock.current = false;
    if (workspaceMounted.current) setUploading(false);
    return true;
  }
  const lineTextarea = (label: string, name: 'photos' | 'sources' | 'externalVideoUrls', value: string[], helper?: string) => (
    <div className="space-y-1.5" key={name}><Label htmlFor={`ed-${name}`}>{label}</Label><Textarea id={`ed-${name}`} value={rawLines[name] ?? (Array.isArray(form[name]) ? value.join('\n') : String(form[name] ?? ''))} rows={4} onChange={e => setLines(name, e.target.value)} />{helper && <p className="text-xs text-muted-foreground">{helper}</p>}</div>
  );
  const field = (label: string, name: keyof FormData, value: string | number, opts?: { type?: string; placeholder?: string; required?: boolean; min?: string; max?: string }) => (
    <div className="space-y-1.5" key={String(name)}>
      <Label htmlFor={`ed-${String(name)}`}>{label}{opts?.required ? ' *' : ''}</Label>
      <Input id={`ed-${String(name)}`} type={opts?.type || 'text'} value={value} min={opts?.min} max={opts?.max} placeholder={opts?.placeholder} onChange={e => set(name, (opts?.type === 'number' ? Number(e.target.value) : e.target.value) as FormData[keyof FormData])} />
    </div>
  );
  const sectionResearch = (field: EditorialSectionField, label: string) => {
    if (kind !== 'cheese' || !editing) return null;
    const session = editorSessionRef.current;
    return <CheeseSectionResearch key={`${session}:${editing.revision}:${field}`} entry={editing} field={field} label={label}
      text={String(form[field] ?? '')} sources={sourceLines(form.sources)} disabled={saving}
      onIntegrate={(base, merged, cited) => integrateSection(field, base, merged, cited, session)} />;
  };
  const textarea = (label: string, name: string, value = String(form[name] ?? ''), helper?: string, researchField?: EditorialSectionField) => (
    <div className="space-y-1.5" key={name}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <Label htmlFor={`ed-${name}`}>{label}</Label>
        {researchField && sectionResearch(researchField, label)}
      </div>
      <Textarea id={`ed-${name}`} value={value} rows={4} onChange={e => set(name, e.target.value)} />
      {helper && <p className="text-xs text-muted-foreground">{helper}</p>}
    </div>
  );
  const relations = (label: string, key: 'cheeseIds' | 'videoIds' | 'productIds', options: { id: string; label: string }[]) => (
    <fieldset className="space-y-2" key={key}><legend className="text-sm font-medium">{label}</legend>
      {relationLoading ? <p className="text-xs text-muted-foreground">Загрузка связанных записей…</p> :
        options.length ? <div className="max-h-44 overflow-auto rounded-md border p-2 space-y-1">
          {options.map(option => <label key={option.id} className="flex items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60 cursor-pointer">
            <input type="checkbox" className="mt-1 accent-primary" checked={((form as any)[key] || []).includes(option.id)} onChange={() => toggleId(key, option.id)} />
            <span>{option.label}</span>
          </label>)}
        </div> : <p className="text-xs text-muted-foreground">Подходящих записей пока нет.</p>}
    </fieldset>
  );

  const videoForm = form as VideoData;
  const cheeseForm = form as CheeseData;
  const draftMilk = useMemo(() => detectCheeseMilk({
    description: cheeseForm.description, characteristics: cheeseForm.characteristics,
  }), [cheeseForm.description, cheeseForm.characteristics]);
  const productionCountry = productionCountryEdited || cheeseForm.productionCountry?.trim()
    ? cheeseForm.productionCountry ?? ''
    : cheeseForm.country ?? '';
  const priceForm = form as PriceData;
  const cheesePhotos = (Array.isArray(cheeseForm.photos) ? cheeseForm.photos : String(cheeseForm.photos ?? '').split(/\r?\n/)).filter(value => value.trim());
  const aiPhotos = aiProposal?.draft.research?.photos || [];
  const photoIdentity = {
    ...(editing ? { entry: { id: editing.id, revision: editing.revision } } : {}),
    title: cheeseForm.title ?? '', nameOriginal: cheeseForm.nameOriginal ?? '',
    country: cheeseForm.country ?? '', region: cheeseForm.region ?? '',
  };
  const photoSession = editorSessionRef.current;

  return (
    <div className="min-h-full bg-[#f5f3ed] text-[#29352f]">
      <div className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-9">
        <div className="mb-7 border-b border-[#d7d8cc] pb-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#a05d41]">Don Giulio Select · редакция</p>
              <h1 className="font-serif text-3xl tracking-tight md:text-4xl">{titles[kind]}</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-[#68746b]">{intros[kind]}</p>
            </div>
            <Button onClick={openCreate} className="bg-[#315647] text-[#f7f4e9] hover:bg-[#244537]"><FilePlus2 className="mr-2 h-4 w-4" />Новая запись</Button>
          </div>
        </div>

        {kind === 'cheese' && <CheeseEditorialMenu value={cheeseStage} onChange={selectCheeseStage} />}

        <div className="mb-6 flex gap-3 border border-[#d9d7ca] bg-[#eae9df] p-4 text-sm leading-5 text-[#59645d]">
          <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-[#a05d41]" />
          <p><strong className="font-semibold text-[#36483f]">Работа редакции.</strong> AI-каталог и черновые предложения по указанным оператором источникам доступны в DEVELOPMENT. Это непроверенные подсказки: оператор сверяет факты и цитаты, а публикация всегда выполняется отдельным действием. {kind === 'cheese' ? 'Статус «Одобрена» означает редакционную готовность, но не публикацию.' : 'Статус «Готово» означает редакционную готовность, но не публикацию.'}</p>
        </div>

        {kind === 'cheese' && cheeseStage === 'drafts' && <EditorialAiCatalog onImported={() => { selectCheeseStage('drafts'); void invalidateEditorial(); }} />}
        {kind === 'cheese' && cheeseStage === 'drafts' && <DraftBatchPanel onReview={({ entry, run }) => openAiProposal(entry, run, run.result)} />}

        {kind === 'price' && <div className="mb-6 rounded-md border-l-4 border-[#b66b48] bg-[#f0e6d9] px-4 py-3 text-sm text-[#684b3d]">Рыночные наблюдения никогда не изменяют цену или доступность товара в каталоге. Новая и отредактированная запись цены всегда возвращается в очередь проверки.</div>}

        {kind === 'price' && <MarketMonitor />}

        {busyError && <div role="alert" className="mb-4 flex items-start gap-2 rounded-md border border-[#d79c89] bg-[#faeee9] p-3 text-sm text-[#8b4535]"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{errorText(busyError)} {isRevisionConflict(busyError) && <button className="underline underline-offset-2" onClick={() => listQuery.refetch()}>Обновить список и открыть заново</button>}</span></div>}

        {batchAction && ((!listQuery.isError && entries.length > 0) || batchReview) &&
          <CheeseBatchAction action={batchAction} count={selectedCheeses.length} eligibleCount={eligibleCheeses.length} busy={requestBusy}
            review={batchReview?.items ?? null} error={batchMutation.error ? errorText(batchMutation.error) : undefined} stale={batchStale}
            onSelectPage={() => setBatchSelection(Object.fromEntries(eligibleCheeses.map(item => [item.id, item.revision])))}
            onClear={() => setBatchSelection({})} onReview={openBatchReview}
            onClose={() => { if (!requestLock.current) setBatchReview(null); }}
            onConfirm={() => { void confirmBatch(); }} onRefresh={refreshBatchList} />}

        {stage === 'published' && <PublishedOriginFilter origins={listQuery.data?.origins || []}
          value={publishedOrigin} onChange={selectPublishedOrigin} loading={listQuery.isFetching}
          unavailable={listQuery.isError} onRetry={() => { void listQuery.refetch(); }} />}

        {listQuery.isLoading ? <div className="space-y-3" aria-label="Загрузка записей">{[0, 1, 2].map(i => <div key={i} className="h-24 animate-pulse rounded-lg bg-[#e5e3d9]" />)}</div> :
          listQuery.isError ? <Card className="border-[#dfdcd0] bg-[#fbfaf6]"><CardContent className="flex flex-col items-center gap-3 py-12 text-center"><AlertCircle className="h-8 w-8 text-[#a05d41]" /><p className="font-medium">Не удалось загрузить записи</p><Button variant="outline" onClick={() => listQuery.refetch()}><RefreshCw className="mr-2 h-4 w-4" />Повторить</Button></CardContent></Card> :
            entries.length === 0 && stage === 'published' && publishedOrigin.originCountry
              ? <Card className="border-dashed border-[#c9cbbf] bg-[#fbfaf6]"><CardContent className="py-12 text-center">
                <h2 className="font-serif text-xl">Нет опубликованных статей для выбранного места</h2>
                <p className="mt-2 text-sm text-muted-foreground">Выберите другую страну или регион происхождения.</p>
                <Button variant="outline" className="mt-4" onClick={() => selectPublishedOrigin({})}>Сбросить фильтр</Button>
              </CardContent></Card> :
            entries.length === 0 ? <Card className="border-dashed border-[#c9cbbf] bg-[#fbfaf6]"><CardContent className="flex flex-col items-center py-16 text-center"><div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#e6ebe4] text-[#315647]"><FilePlus2 className="h-5 w-5" /></div><h2 className="font-serif text-xl">{kind === 'cheese' ? 'В этом разделе пока нет статей' : 'Пока нет записей'}</h2><p className="mt-1 max-w-sm text-sm text-muted-foreground">{kind === 'cheese' ? 'Выберите другой раздел или создайте новую статью. Одобрение и публикация выполняются отдельно.' : 'Создайте первую запись редакции. Публикация выполняется отдельно от статуса «Готово».'}</p><Button className="mt-5 bg-[#315647] hover:bg-[#244537]" onClick={openCreate}>Создать запись</Button></CardContent></Card> :
              stage === 'published' ? <PublishedCheeseList entries={entries} disabled={requestBusy} onEdit={openEdit} /> :
              <div className="space-y-3">
                {entries.map(entry => {
                  const data = entry.data as FormData;
                  const price = entry.kind === 'price' ? entry.data as PriceData : null;
                  const relatedPriceCheese = price ? cheeses.find(item => item.id === price.cheeseId) : null;
                  const rowTitle = price
                    ? (relatedPriceCheese ? entryName(relatedPriceCheese) : 'Наблюдение цены')
                    : entryName(entry);
                  const relatedCheese = entry.kind === 'video' ? cheeses.find(item => item.id === (entry.data as VideoData).cheeseIds[0]) : null;
                  return <Card id={`entry-${entry.id}`} key={entry.id} className="overflow-hidden border-[#deddd2] bg-[#fbfaf6] shadow-[0_2px_10px_rgba(42,55,47,0.035)]">
                    <CardContent className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:p-5">
                      {eligibleCheeseIds.has(entry.id) &&
                        <label className="flex min-h-8 shrink-0 cursor-pointer items-center gap-2 text-xs text-[#486252]">
                          <input type="checkbox" aria-label={`Выбрать «${rowTitle}»`} data-testid={`cheese-batch-select-${entry.id}`}
                            className="h-5 w-5 accent-[#315647]" disabled={requestBusy}
                            checked={batchSelection[entry.id] === entry.revision}
                            onChange={event => { const checked = event.target.checked; setBatchSelection(previous => {
                              const next = { ...previous };
                              if (checked) next[entry.id] = entry.revision;
                              else delete next[entry.id];
                              return next;
                            }); }} />
                          <span className="md:sr-only">Выбрать</span>
                        </label>}
                      {entry.kind === 'video' && (entry.data as VideoData).cover && <img src={(entry.data as VideoData).cover} alt="" className="h-20 w-28 rounded object-cover" />}
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex flex-wrap items-center gap-2"><h2 className="font-serif text-lg">{rowTitle}</h2>
                          {entry.kind === 'cheese' && cheeseNameOriginal(entry) && <span className="text-sm italic text-[#778278]">{cheeseNameOriginal(entry)}</span>}
                          <Badge variant="outline" className="border-[#c7cec3] bg-[#eef1eb] text-[#486252]">{statusLabel(entry)}</Badge>
                          {entry.kind === 'cheese' && <Badge variant="outline">Вид молока: {cheeseMilkText(resolveCheeseMilk(entry.data as CheeseData))}</Badge>}
                          {price && <Badge variant="outline" className="border-[#dfc9b5] bg-[#f5ece2] text-[#84563e]">{price.sourceType === 'user' ? 'Сообщение пользователя' : 'Источник в интернете'}</Badge>}
                        </div>
                        <p className="text-sm text-[#6e776f]">{price ? `${price.country} · ${price.store} · ${price.price} ${price.currency} за ${price.packageQuantity} ${price.packageUnit}` : data.description || 'Без описания'}</p>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#8a9188]">
                          <span>Изменено {dateLabel(entry.updatedAt)}</span>
                          {price && <span>Наблюдение {dateLabel(price.observedOn)}</span>}
                          {price && <span>{pricePerKg(price) === null ? 'Цена за кг: не рассчитывается для штучной фасовки' : `≈ ${pricePerKg(price)!.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${price.currency}/кг`}</span>}
                          {relatedCheese && <span>Связанный сыр: {entryName(relatedCheese)}</span>}
                          {entry.kind === 'cheese' && <span>Происхождение: {(entry.data as CheeseData).country}{(entry.data as CheeseData).productionCountry ? ` · производство: ${(entry.data as CheeseData).productionCountry}` : ''}</span>}
                          {batchAction === 'approve' && !eligibleCheeseIds.has(entry.id) &&
                            <span className="text-[#84563e]">Для одобрения заполните обязательные поля</span>}
                        </div>
                        {entry.moderationNote && <p className="mt-2 text-xs text-[#6c625a]">Решение модерации: {entry.moderationNote}</p>}
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        {kind === 'price' && entry.moderation === 'pending' && <Button size="sm" variant="outline" disabled={requestBusy} onClick={() => { if (requestLock.current) return; moderateMutation.reset(); setModerationTarget(entry); setModerationNote(''); setDecision('approved'); }}><Check className="mr-1.5 h-4 w-4" />Проверить</Button>}
                        {entry.kind !== 'price' && entry.publication && <Button size="sm" variant="outline" disabled={requestBusy} onClick={() => { void changePublication(entry, 'unpublish'); }}>Снять с публикации</Button>}
                        {entry.kind !== 'price' && (entry.data as VideoData | CheeseData).status === 'ready' && (!entry.publication || entry.publication.publishedRevision !== entry.revision) && <Button size="sm" disabled={requestBusy} className="bg-[#315647] text-white hover:bg-[#244537]" onClick={() => { void changePublication(entry, 'publish'); }}>{entry.publication ? 'Опубликовать изменения' : 'Опубликовать'}</Button>}
                        <Button size="sm" variant="outline" disabled={requestBusy} onClick={() => openEdit(entry)}><Pencil className="mr-1.5 h-4 w-4" />Изменить</Button>
                        <Button size="icon" variant="ghost" className="text-[#9d4d3f] hover:bg-[#f7e9e4]" aria-label={`Удалить ${rowTitle}`} disabled={requestBusy} onClick={() => { void deleteEntry(entry, rowTitle); }}><Trash2 className="h-4 w-4" /></Button>
                      </div>
                    </CardContent>
                      {kind === 'cheese' && <div className="px-4 pb-4 md:px-5"><CheeseAiDraft mode="research" entry={entry} onApplied={(saved, options) => handleAiEntryApplied(saved, options)} onProposalReady={openAiProposal} onIdentitySave={updateEditorialIdentity} /></div>}
                  </Card>;
                })}
              </div>}

        {!listQuery.isLoading && !listQuery.isError && total > PAGE_SIZE && <div className="mt-5 flex items-center justify-between border-t border-[#d7d8cc] pt-4 text-sm"><span className="text-muted-foreground">Показаны {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} из {total}</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={page === 0 || requestBusy} onClick={() => navigatePage(-1)}><ArrowLeft className="mr-1 h-4 w-4" />Назад</Button><Button size="sm" variant="outline" disabled={(page + 1) * PAGE_SIZE >= total || requestBusy} onClick={() => navigatePage(1)}>Далее<ArrowRight className="ml-1 h-4 w-4" /></Button></div></div>}

        <Dialog open={dialog} onOpenChange={open => !open && closeDialog()}>
          <DialogContent data-testid="editorial-entry-editor" data-entry-revision={editing?.revision} className="!left-4 !w-[calc(100vw-2rem)] !translate-x-0 grid-cols-[minmax(0,1fr)] max-h-[92dvh] max-w-2xl overflow-y-auto border-[#d7d8cc] bg-[#fbfaf6] sm:!left-[50%] sm:!w-full sm:!translate-x-[-50%]">
            <DialogHeader><DialogTitle className="font-serif text-2xl">{editing ? 'Редактирование' : 'Новая запись'} · {titles[kind]}</DialogTitle></DialogHeader>
            {kind === 'cheese' && <div className="space-y-3 border-b border-[#d7d8cc] pb-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">{publishOnSave ? 'При сохранении статья будет одобрена и опубликована для читателей.' : 'Сохранить изменения можно здесь или внизу статьи.'}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" data-testid="editorial-photo-shortcut" aria-controls="editorial-cheese-photos"
                    onClick={() => {
                      photoEditorRef.current?.focus({ preventScroll: true });
                      photoEditorRef.current?.scrollIntoView({ block: 'start' });
                    }}><Image className="mr-1.5 h-4 w-4" aria-hidden="true" />К поиску фотографий</Button>
                  {saveButton('top')}
                </div>
              </div>
              {validation.length > 0 && <div role="alert" className="text-sm text-[#8b4535]">{validation.join(' · ')}</div>}
              {(createMutation.error || updateMutation.error) && <div role="alert" className="text-sm text-[#8b4535]">{errorText(createMutation.error || updateMutation.error)}</div>}
            </div>}
            <div className="space-y-5 py-2">
              <fieldset disabled={saving} className="min-w-0 w-full space-y-5 disabled:opacity-70">
              {kind !== 'price' && <>
                {kind === 'cheese' ? <div className="grid gap-4 sm:grid-cols-2">
                  {field('Название по-русски', 'title', cheeseForm.title, { required: true })}
                  {field('Оригинальное название', 'nameOriginal', cheeseForm.nameOriginal, { placeholder: 'Например, Parmigiano Reggiano' })}
                </div> : field('Заголовок', 'title', (form as VideoData).title, { required: true })}
                {textarea('Описание', 'description', (form as VideoData | CheeseData).description, undefined, 'description')}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5"><Label htmlFor="ed-status">{kind === 'cheese' ? 'Состояние статьи' : 'Внутренний статус'}</Label><select id="ed-status" className={nativeSelectClass} disabled={Boolean(aiProposal)} value={kind === 'cheese' && publishOnSave ? 'publish' : (form as VideoData | CheeseData).status} onChange={e => { const publish = kind === 'cheese' && e.target.value === 'publish'; setPublishOnSave(publish); set('status', publish ? 'ready' : e.target.value); }}>{kind === 'cheese' ? <><option value="draft">В редакции</option><option value="pending_review">Ожидает подтверждения</option><option value="ready">Одобрена</option><option value="publish">Одобрить и опубликовать</option></> : <><option value="draft">Черновик</option><option value="ready">Готово к редакционному этапу</option></>}</select>{kind === 'cheese' && <p className="text-xs text-muted-foreground">{aiProposal ? 'Предложение сохраняется как ожидающее проверки. Одобрение и публикация — отдельные действия.' : publishOnSave ? 'Сохранение одобрит и опубликует эту версию. Все обязательные поля должны быть заполнены.' : 'Статус «Одобрена» сам по себе не публикует статью. Для публикации при сохранении выберите «Одобрить и опубликовать».'}</p>}</div>
                  {field('Порядок', 'sortOrder', (form as VideoData | CheeseData).sortOrder, { type: 'number', min: '0' })}
                </div>
              </>}
              {kind === 'video' && <>
                {field('Ссылка на видео / плейлист', 'url', videoForm.url, { required: true, placeholder: 'https://youtu.be/…' })}
                <div className="space-y-2"><Label htmlFor="ed-cover">Обложка — URL или путь</Label><Input id="ed-cover" value={videoForm.cover} placeholder="URL или путь загруженного изображения" onChange={e => set('cover', e.target.value)} /><Label htmlFor="ed-cover-file" className="text-xs text-muted-foreground">Загрузить файл</Label><Input id="ed-cover-file" type="file" accept="image/*" disabled={uploading} onChange={e => { void uploadCover(e.target.files?.[0]); e.currentTarget.value = ''; }} /><p className="text-xs text-muted-foreground">Можно указать ссылку или загрузить файл в хранилище.</p></div>
                <div className="space-y-1.5"><Label htmlFor="ed-category">Направление</Label><select id="ed-category" className={nativeSelectClass} value={videoForm.category} onChange={e => set('category', e.target.value as VideoData['category'])}><option value="recipe">Рецепт</option><option value="interview">Интервью</option><option value="review">Обзор</option><option value="places">Места</option></select></div>
                {relations('Связанные сырные статьи', 'cheeseIds', cheeses.map(entry => ({ id: entry.id, label: entryName(entry) })))}
              </>}
              {kind === 'cheese' && <>
                <CheeseMilkEditor value={cheeseForm.milkComposition} mode={cheeseForm.milkMode} onModeChange={value => set('milkMode', value)}
                  detected={draftMilk} disabled={saving} onChange={value => set('milkComposition', value)} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {field('Страна происхождения', 'country', cheeseForm.country, { required: true })}
                  <div className="space-y-1.5">
                    {field('Регион', 'region', cheeseForm.region)}
                    {sectionResearch('region', 'Регион')}
                  </div>
                </div>
                <CheeseGeoEditor disabled={saving} value={{ ...cheeseForm, productionPoints: (cheeseForm as CheeseData & { productionPoints?: { id: string; label: string; latitude: number; longitude: number }[] }).productionPoints || [] }} onChange={next => setForm((current: CheeseData) => ({ ...current, ...next }))} />
                <div className="space-y-1.5">
                  <Label htmlFor="ed-productionCountry">Фактическая страна производства</Label>
                  <Input id="ed-productionCountry" value={productionCountry} maxLength={100} aria-describedby="ed-productionCountry-hint"
                    onChange={event => {
                      setProductionCountryEdited(true);
                      set('productionCountry', event.target.value);
                    }}
                    onBlur={event => { if (!event.target.value.trim()) setProductionCountryEdited(false); }} />
                  <p id="ed-productionCountry-hint" className="text-xs text-muted-foreground">По умолчанию — страна происхождения. Если сыр производят в другой стране, укажите её.</p>
                </div>
                {textarea('История', 'history', undefined, undefined, 'history')}
                {textarea('Характеристики', 'characteristics', undefined, undefined, 'characteristics')}
                {textarea('Кулинарное использование', 'culinaryUses', undefined, undefined, 'culinaryUses')}
                {aiProposal && <section data-testid="ai-proposal-review" className="space-y-3 rounded-md border border-[#cbd4c8] bg-[#edf1e9] p-3">
                  <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#8a654e]">Предложение · ожидает проверки</p><h3 className="mt-1 font-serif text-lg">Сверьте текст и географию</h3><p className="text-xs leading-5 text-[#607066]">Результат исследования не считается подтверждённым. Сохранение перенесёт выбранные данные в статус ожидания; публикации не будет.</p></div>
                  {!!aiProposal.draft.warnings.length && <div className="rounded border border-[#dfc9b5] bg-[#f5ece2] p-2 text-xs text-[#75533e]"><strong>Замечания поиска</strong><ul className="mt-1 list-inside list-disc">{aiProposal.draft.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul></div>}
                  {!!aiProposal.draft.origin?.candidates.length && <fieldset className="space-y-1.5"><legend className="text-xs font-semibold">Предложенные точки происхождения · необязательно</legend>{aiProposal.draft.origin.candidates.map(candidate => <label key={candidate.id} className="flex cursor-pointer items-start gap-2 rounded border border-[#d9d7ca] bg-[#fbfaf6] p-2 text-xs"><input type="radio" name="ai-proposal-origin" className="mt-0.5 accent-[#315647]" checked={aiProposal.selectedOriginId === candidate.id} onChange={() => {
                    setAiProposal(current => current ? { ...current, selectedOriginId: candidate.id } : current);
                    setForm((current: CheeseData) => ({ ...current, latitude: candidate.latitude, longitude: candidate.longitude, sources: Array.from(new Set([...(current.sources || []), candidate.url])) }));
                  }} /><span><strong>{candidate.label}</strong><span className="block text-[#718075]">{candidate.latitude}, {candidate.longitude} · точка происхождения, не место производства</span></span></label>)}</fieldset>}
                  {!!aiPhotos.length && <fieldset className="space-y-2">
                    <legend className="text-xs font-semibold">Фотографии · выберите вручную, если права подтверждены</legend>
                    {aiPhotos.map(photo => <label key={photo.id} className="flex cursor-pointer gap-3 rounded border border-[#d9d7ca] bg-[#fbfaf6] p-2 text-xs">
                      <input type="checkbox" className="mt-1 accent-[#315647]" checked={aiProposal.selectedPhotoIds.includes(photo.id)} disabled={!aiProposal.selectedPhotoIds.includes(photo.id) && aiProposal.selectedPhotoIds.length >= 3} onChange={event => {
                        const nextIds = event.target.checked ? [...aiProposal.selectedPhotoIds, photo.id] : aiProposal.selectedPhotoIds.filter(id => id !== photo.id);
                        setAiProposal(current => current ? { ...current, selectedPhotoIds: nextIds, photoRightsConfirmed: false } : current);
                        const selectedUrls = aiPhotos.filter(item => nextIds.includes(item.id)).map(item => item.imageUrl);
                        const priorSuggestions = aiPhotos.map(item => item.imageUrl);
                        setForm((current: CheeseData) => {
                          const existing = Array.isArray(current.photos) ? current.photos : String(current.photos || '').split(/\r?\n/).filter(Boolean);
                          const photos = [...existing.filter(url => !priorSuggestions.includes(url)), ...selectedUrls];
                          setRawLines(lines => ({ ...lines, photos: photos.join('\n') }));
                          return { ...current, photos };
                        });
                      }} />
                      <img src={photo.imageUrl} alt="" className="h-14 w-20 shrink-0 rounded object-cover" />
                      <span className="min-w-0"><strong className="block">{photo.label || 'Фотография-кандидат'}</strong><span className="mt-0.5 block break-all text-[#718075]">Источник: {photo.sourceUrl}</span>{photo.licenseUrl && <span className="block break-all text-[#718075]">Условия: {photo.licenseUrl}</span>}</span>
                    </label>)}
                    {aiProposal.selectedPhotoIds.length > 0 && <label className="flex items-start gap-2 rounded border border-[#dfc9b5] bg-[#f5ece2] p-2.5 text-xs text-[#684b3d]"><input data-testid="ai-photo-rights-confirm" type="checkbox" className="mt-0.5 accent-[#315647]" checked={aiProposal.photoRightsConfirmed} onChange={event => setAiProposal(current => current ? { ...current, photoRightsConfirmed: event.target.checked } : current)} /><span>Я проверил(а) лицензию и подтверждаю право использовать каждую выбранную фотографию.</span></label>}
                  </fieldset>}
                  <p className="text-[11px] text-[#718075]">Источники исследования добавлены в список источников статьи. Текст можно отредактировать выше до нажатия кнопки сохранения.</p>
                  <label className="flex items-start gap-2 rounded border border-[#bcc7b9] bg-[#fbfaf6] p-2.5 text-xs text-[#43574a]">
                    <input data-testid="ai-proposal-editorial-confirm" type="checkbox" className="mt-0.5 accent-[#315647]" checked={aiProposal.operatorConfirmed} onChange={event => setAiProposal(current => current ? { ...current, operatorConfirmed: event.target.checked } : current)} />
                    <span>Я сверил(а) предложенные сведения и подтверждаю их перенос в статью для редакционной проверки.</span>
                  </label>
                </section>}
                <section ref={photoEditorRef} id="editorial-cheese-photos" tabIndex={-1} aria-labelledby="editorial-cheese-photos-label"
                  data-testid="cheese-photo-editor" className="space-y-2 rounded-md border border-[#d9d7ca] bg-[#f5f3eb] p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Label id="editorial-cheese-photos-label" htmlFor="ed-photos">Фотографии · обязательны для статуса «Одобрена»</Label>
                    <span className="text-xs text-[#718075]">{cheesePhotos.length} из 12</span>
                  </div>
                  {cheesePhotos.length === 0
                    ? <p className="text-sm text-[#79583f]">Фотографий пока нет. Добавьте файл, вставьте изображение из буфера или укажите URL ниже. Для статуса «Одобрена» нужна хотя бы одна фотография.</p>
                    : <p className="text-sm text-[#526158]">Указано фотографий: {cheesePhotos.length}. Удаление убирает фото только из текущего черновика.</p>}
                  <p className="text-xs text-[#718075]">Добавляйте только изображения, на использование которых у редакции есть права.</p>
                  <EditorialPhotoSearch key={`${photoSession}:${JSON.stringify(photoIdentity)}`} identity={photoIdentity}
                    photos={cheesePhotos} priorSuggestions={aiPhotos} disabled={saving}
                    onAdd={selected => appendSearchedPhotos(selected, photoSession)} />
                  <EditorialPhotoUpload
                    key={editorSessionRef.current}
                    photos={cheesePhotos}
                    sessionKey={editorSessionRef.current}
                    disabled={saving}
                    onAppendPhotos={appendUploadedPhotos}
                    onRemovePhoto={(index, sessionKey) => {
                      if (editorSessionRef.current !== sessionKey) return;
                      const currentPhotos = formRef.current.photos;
                      const current = (Array.isArray(currentPhotos) ? currentPhotos : String(currentPhotos ?? '').split(/\r?\n/))
                        .filter((photo: string) => photo.trim());
                      setDraftPhotos(current.filter((_, photoIndex) => photoIndex !== index), sessionKey);
                      const removedUrl = current[index];
                      setAiProposal(proposal => {
                        if (!proposal) return proposal;
                        const removedIds = new Set((proposal.draft.research?.photos || [])
                          .filter(photo => photo.imageUrl === removedUrl).map(photo => photo.id));
                        const nextIds = proposal.selectedPhotoIds.filter(id => !removedIds.has(id));
                        return nextIds.length === proposal.selectedPhotoIds.length ? proposal
                          : { ...proposal, selectedPhotoIds: nextIds, photoRightsConfirmed: false };
                      });
                    }}
                    onUploadingChange={setPhotoUploading}
                  />
                  <Textarea id="ed-photos" value={rawLines.photos ?? (Array.isArray(cheeseForm.photos) ? cheeseForm.photos.join('\n') : String(cheeseForm.photos ?? ''))} rows={4} onChange={e => setLines('photos', e.target.value)} placeholder="https://… · по одному URL на строку" />
                  <p className="text-xs text-[#718075]">До 12 URL или путей изображений. Пустые строки игнорируются. Внешние URL не загружаются автоматически; добавленные файлы сохраняются в черновике после обычного нажатия «Сохранить изменения».</p>
                </section>
                {lineTextarea('Источники — по одному http(s) URL на строку · обязательны для «Одобрена»', 'sources', cheeseForm.sources, 'До 30 источников.')}
                <EditorialProductLinks products={products} selected={cheeseForm.productIds ?? []}
                  loading={productsQuery.isLoading} unavailable={productsQuery.isError && !productsQuery.data}
                  disabled={saving} onRetry={() => { void productsQuery.refetch(); }}
                  onToggle={id => toggleId('productIds', id)} />
                {relations('Связанные видео — необязательно', 'videoIds', videos.map(entry => ({ id: entry.id, label: entryName(entry) })))}
                {lineTextarea('Внешние видео-ссылки — необязательно', 'externalVideoUrls', cheeseForm.externalVideoUrls, 'Не обязательны для статуса «Одобрена». Ссылки YouTube или публичные посты Telegram.')}
                {editing && <div data-testid="cheese-saved-status" className="rounded-md border border-[#d9d7ca] bg-[#f2f0e7] px-3 py-2 text-sm text-[#53645a]">Сохранённое состояние: <strong>{statusLabel(editing)}</strong>{editing.publication && <span className="ml-1">· опубликованная версия {editing.publication.publishedRevision}</span>}</div>}
                {cheeseForm.status === 'ready' && <div data-testid="cheese-ready-requirements" aria-live="polite" className="rounded-md border border-[#dfc9b5] bg-[#f5ece2] p-3 text-sm text-[#684b3d]">
                  {(() => {
                    const missing = missingCheeseReadyRequirements(cheeseForm);
                    return missing.length
                      ? <><p className="font-semibold">Для статуса «Одобрена» ещё нужны:</p><ul className="mt-1 list-inside list-disc">{missing.map(item => <li key={item}>{item}</li>)}</ul></>
                      : <p className="font-semibold">Обязательные поля для «Одобрена» заполнены. Сохранение всё равно проверит формат ссылок и координат.</p>;
                  })()}
                  <p className="mt-2 text-xs">Регион, оригинальное название, связанные товары и видео — необязательны. Для черновика эти требования не блокируют сохранение.</p>
                </div>}
              </>}
              {kind === 'price' && <>
                <div className="space-y-1.5"><Label htmlFor="ed-cheeseId">Сырная статья *</Label><select id="ed-cheeseId" className={nativeSelectClass} value={priceForm.cheeseId} onChange={e => set('cheeseId', e.target.value)}><option value="">{cheeseQuery.isLoading ? 'Загрузка статей…' : 'Выберите сыр'}</option>{cheeses.map(entry => <option key={entry.id} value={entry.id}>{entryName(entry)}</option>)}</select></div>
                <div className="space-y-1.5"><Label htmlFor="ed-sourceType">Происхождение записи *</Label><select id="ed-sourceType" className={nativeSelectClass} value={priceForm.sourceType} onChange={e => set('sourceType', e.target.value as PriceData['sourceType'])}><option value="internet">Наблюдение в интернете</option><option value="user">Сообщение пользователя, зафиксированное вручную</option></select></div>
                <div className="grid gap-4 sm:grid-cols-3">{field('Цена упаковки', 'price', priceForm.price, { type: 'number', required: true, min: '0.01' })}{field('Валюта ISO 4217', 'currency', priceForm.currency, { required: true, placeholder: 'EUR' })}<div className="space-y-1.5"><Label htmlFor="ed-packageUnit">Единица *</Label><select id="ed-packageUnit" className={nativeSelectClass} value={priceForm.packageUnit} onChange={e => set('packageUnit', e.target.value as PriceData['packageUnit'])}><option value="kg">кг</option><option value="g">г</option><option value="piece">шт.</option></select></div></div>
                <div className="grid gap-4 sm:grid-cols-2">{field('Количество в упаковке', 'packageQuantity', priceForm.packageQuantity, { type: 'number', required: true, min: '0.001' })}{field('Дата наблюдения', 'observedOn', priceForm.observedOn, { type: 'date', required: true })}</div>
                <div className="grid gap-4 sm:grid-cols-2">{field('Страна', 'country', priceForm.country, { required: true })}{field('Магазин', 'store', priceForm.store, { required: true })}</div>
                {field('Ссылка на источник', 'sourceUrl', priceForm.sourceUrl, { required: priceForm.sourceType === 'internet', placeholder: 'https://…' })}
                {priceForm.sourceType === 'user' && <p className="text-xs text-muted-foreground">Для наблюдения в обычном магазине ссылка необязательна. Укажите магазин, дату и пояснение для модератора.</p>}
                {textarea('Условия предложения', 'offerConditions', String(form.offerConditions ?? ''), 'Условия цены, указанные продавцом. Это поле отображается публично после одобрения наблюдения.')}
                {textarea('Примечания', 'notes', priceForm.notes)}
                <div className="rounded-md bg-[#e9eee7] p-3 text-sm text-[#405b49]">{priceForm.packageUnit === 'piece' ? 'Цена за килограмм не рассчитывается: масса одной штуки неизвестна.' : `Расчётная цена за кг: ${pricePerKg(priceForm)!.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${priceForm.currency}/кг`}</div>
                <p className="text-xs text-[#7d6657]">После сохранения запись станет ожидающей модерации. При редактировании цена снова требует решения оператора.</p>
              </>}
              {validation.length > 0 && <div role="alert" className="rounded-md border border-[#d79c89] bg-[#faeee9] p-3 text-sm text-[#8b4535]"><p className="mb-1 font-medium">Проверьте поля:</p><ul className="list-inside list-disc">{validation.map((message, i) => <li key={`${message}-${i}`}>{message}</li>)}</ul></div>}
              {(createMutation.error || updateMutation.error) && <div role="alert" className="rounded-md border border-[#d79c89] bg-[#faeee9] p-3 text-sm text-[#8b4535]">{errorText(createMutation.error || updateMutation.error)} {isRevisionConflict(createMutation.error || updateMutation.error) && <button className="underline underline-offset-2" onClick={() => { void listQuery.refetch(); }}>Обновить список и открыть заново</button>}</div>}
              {editing && dirty && <p className="text-xs text-muted-foreground">Есть несохранённые изменения.</p>}
              </fieldset>
              {editing && <section className="rounded-md border border-[#d9d7ca] bg-[#f5f3eb] p-3">
                <h3 className="mb-2 text-sm font-semibold text-[#43574a]">История поиска и альтернативные источники · ИИ</h3>
                {(dirty || aiProposal) && <p className="mb-2 rounded border border-[#dfc9b5] bg-[#f5ece2] p-2.5 text-xs leading-5 text-[#684b3d]">Альтернативный поиск использует сохранённую версию. Чтобы дополнить текущий текст без сохранения, используйте кнопку рядом с нужным разделом.</p>}
                 <CheeseAiDraft mode="editor" entry={editing} onApplied={handleAiProposalUpdated} actionsDisabled={dirty || Boolean(aiProposal) || uploading || photoUploadLock.current} onBusyChange={onEditorAiBusyChange} />
              </section>}
            </div>
            {kind === 'cheese' && editing?.publication && <section className="space-y-2 border-t border-[#d7d8cc] pt-3">
              <p className="text-xs text-muted-foreground">Действия с опубликованной статьёй доступны после сохранения изменений.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={saving || dirty || Boolean(aiProposal)}
                  onClick={() => { void changePublication(editing, 'unpublish'); }}>Снять с публикации</Button>
                {(editing.data as CheeseData).status === 'ready' && editing.publication.publishedRevision !== editing.revision &&
                  <Button type="button" variant="outline" size="sm" disabled={saving || dirty || Boolean(aiProposal)}
                    onClick={() => { void changePublication(editing, 'publish'); }}>Опубликовать изменения</Button>}
                <Button type="button" variant="ghost" size="sm" className="text-[#9d4d3f]" disabled={saving || dirty || Boolean(aiProposal)}
                  onClick={() => { void deleteEntry(editing, entryName(editing)); }}>Удалить статью</Button>
              </div>
              {(publishMutation.error || unpublishMutation.error || deleteMutation.error) &&
                <p role="alert" className="text-sm text-[#8b4535]">{errorText(publishMutation.error || unpublishMutation.error || deleteMutation.error)}</p>}
            </section>}
            <DialogFooter className="gap-2 sm:gap-2"><Button variant="outline" disabled={saving} onClick={() => closeDialog()}>Отмена</Button>{saveButton('bottom')}</DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={!!moderationTarget} onOpenChange={open => { if (!open && !requestLock.current) setModerationTarget(null); }}>
          <DialogContent className="border-[#d7d8cc] bg-[#fbfaf6]">
            <DialogHeader><DialogTitle className="font-serif text-xl">Решение по наблюдению цены</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">{moderationTarget && (cheeses.find(entry => entry.id === (moderationTarget.data as PriceData).cheeseId) ? entryName(cheeses.find(entry => entry.id === (moderationTarget.data as PriceData).cheeseId)!) : 'Наблюдение цены')} · решение и пояснение будут сохранены.</p>
            <div className="space-y-2"><Label htmlFor="ed-moderation-decision">Решение</Label><select id="ed-moderation-decision" className={nativeSelectClass} value={decision} onChange={e => setDecision(e.target.value as 'approved' | 'rejected')}><option value="approved">Одобрить</option><option value="rejected">Отклонить</option></select></div>
            <div className="space-y-2"><Label htmlFor="ed-moderation-note">Примечание обязательно</Label><Textarea id="ed-moderation-note" value={moderationNote} onChange={e => setModerationNote(e.target.value)} maxLength={2000} placeholder="Почему наблюдение принято или отклонено?" /></div>
            {moderateMutation.error && <p role="alert" className="text-sm text-destructive">{errorText(moderateMutation.error)}</p>}
            <DialogFooter><Button variant="outline" disabled={requestBusy} onClick={() => setModerationTarget(null)}>Отмена</Button><Button disabled={requestBusy || !moderationNote.trim()} onClick={() => { void saveModeration(); }} className="bg-[#315647] hover:bg-[#244537]">{requestBusy ? 'Сохранение…' : 'Сохранить решение'}</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
