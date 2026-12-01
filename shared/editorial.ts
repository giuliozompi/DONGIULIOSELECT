import { z } from 'zod';
import { cheeseMilkTypes, resolveCheeseMilk } from './editorial-cheese-milk';

// Stored editorial data is plain text, never trusted HTML or embed code.
const text = (max = 4000) => z.string().trim().max(max);
const required = (max = 200) => text(max).min(1, 'Обязательное поле');
export const editorialRegionMaxLength = 2000;
export const editorialKinds = ['video', 'cheese', 'price'] as const;
export const cheeseEditorialBatchLimit = 20;
export const cheeseEditorialBatchSchema = z.object({
  entries: z.array(z.object({
    id: z.string().uuid().transform(id => id.toLowerCase()),
    revision: z.number().int().positive(),
  }).strict()).min(1).max(cheeseEditorialBatchLimit)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Статьи не должны повторяться'),
}).strict();
export type CheeseEditorialBatchAction = 'approve' | 'publish';
const httpUrl = z.string().trim().max(2000).url().refine(value => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    // Refinements also run on invalid URL strings and on the local-path
    // alternative of the image union. Validation must return an issue, not throw.
    return false;
  }
}, 'Нужна ссылка http(s) без пароля');
const image = z.union([z.literal(''), httpUrl, z.string().regex(/^\/(?:objects|public-objects|uploads)\/[^\s?#]+$/)]).default('');
export const videoUrl = httpUrl.refine(value => {
  try {
  const u = new URL(value);
  return (
    ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(u.hostname) &&
    ((u.pathname === '/watch' && !!u.searchParams.get('v')) ||
      (u.pathname === '/playlist' && !!u.searchParams.get('list')) ||
      /^\/(?:shorts|live)\/[\w-]+\/?$/.test(u.pathname))
  ) || (u.hostname === 'youtu.be' && /^\/[\w-]+\/?$/.test(u.pathname)) ||
    (u.hostname === 't.me' && /^\/[A-Za-z0-9_]+\/\d+\/?$/.test(u.pathname));
  } catch { return false; }
}, 'Укажите ссылку на видео/плейлист YouTube или публичный пост Telegram');
const ids = z.array(z.string().uuid()).max(100).refine(a => new Set(a).size === a.length, 'Повторяющиеся связи');
const base = {
  title: required(),
  description: text(10000).default(''),
  status: z.enum(['draft', 'ready']).default('draft'),
  sortOrder: z.number().int().min(0).max(100000).default(0),
};
export const videoDataSchema = z.object({
  ...base, url: videoUrl, cover: image,
  category: z.enum(['recipe', 'interview', 'review', 'places']),
  cheeseIds: ids.default([]),
}).strict();
const validMilkShare = 'Доля молока должна быть больше 0 и не больше 100%, с точностью до двух знаков.';
export const cheeseMilkCompositionSchema = z.array(z.object({
  type: z.enum(cheeseMilkTypes),
  percentage: z.number({ invalid_type_error: validMilkShare }).finite(validMilkShare).gt(0, validMilkShare).max(100, validMilkShare)
    .refine(value => Math.round(value * 100) / 100 === value, validMilkShare).optional(),
}).strict()).min(1).max(cheeseMilkTypes.length).superRefine((items, ctx) => {
  if (new Set(items.map(item => item.type)).size !== items.length)
    ctx.addIssue({ code: 'custom', message: 'Виды молока не должны повторяться.' });
  // Integer hundredths avoid rounding errors when adding decimal shares.
  const total = items.reduce((sum, item) => sum + Math.round((item.percentage ?? 0) * 100), 0);
  const complete = items.every(item => item.percentage !== undefined);
  if (total > 10000) ctx.addIssue({ code: 'custom', message: 'Сумма долей не может превышать 100%.' });
  else if (complete && total !== 10000)
    ctx.addIssue({ code: 'custom', message: 'Если указаны все доли, их сумма должна быть 100%.' });
  else if (!complete && total === 10000)
    ctx.addIssue({ code: 'custom', message: 'Оставьте часть от 100% для видов молока с неизвестной долей.' });
});
export const cheeseDataSchema = z.object({
  ...base,
  status: z.enum(['draft', 'pending_review', 'ready']).default('draft'),
  // Written only by a successful server-side transfer; regular edits preserve it.
  aiResearch: z.object({
    runId: z.string().uuid(),
    searchedAt: z.string().datetime(),
    transferredAt: z.string().datetime(),
  }).strict().optional(),
  nameOriginal: text(200).default(''), photos: z.array(image).max(12).default([]),
  country: required(100), region: text(editorialRegionMaxLength).default(''),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  // Separate from the representative historical origin; absent on older articles.
  productionPoints: z.array(z.object({
    id: z.string().trim().min(1).max(100),
    label: z.string().trim().min(1, 'Укажите название места производства').max(200),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).strict()).max(20).refine(points => new Set(points.map(point => point.id)).size === points.length,
    'Повторяющиеся точки производства').optional(),
  history: text(20000).default(''), characteristics: text(20000).default(''),
  milkComposition: cheeseMilkCompositionSchema.optional(),
  milkMode: z.enum(['mixed', 'variants', 'unspecified']).optional(),
  culinaryUses: text(20000).default(''), productionCountry: text(100).default(''),
  sources: z.array(httpUrl).max(30).default([]),
  productIds: z.array(required(100)).max(100).default([]),
  videoIds: ids.default([]), externalVideoUrls: z.array(videoUrl).max(30).default([]),
}).strict().superRefine((data, ctx) => {
  const detectedMilk = resolveCheeseMilk(data);
  if (detectedMilk.status === 'known' && detectedMilk.mode === 'variants' && data.milkComposition?.some(item => item.percentage !== undefined))
    ctx.addIssue({ code: 'custom', message: 'Для отдельных вариантов не указывайте общие доли смеси.', path: ['milkComposition'] });
  if ((data.latitude === null) !== (data.longitude === null))
    ctx.addIssue({ code: 'custom', message: 'Укажите обе координаты', path: ['latitude'] });
  if (data.status === 'ready' && (!data.history || !data.characteristics || !data.culinaryUses ||
    !data.sources.length || !data.photos.filter(Boolean).length || data.latitude === null))
    ctx.addIssue({ code: 'custom', message: 'Для готовой статьи нужны фото, координаты, история, характеристики, использование и источники', path: ['status'] });
});
export const editorialToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());
export const priceDataSchema = z.object({
  cheeseId: z.string().uuid(), sourceType: z.enum(['internet', 'user']),
  price: z.number().positive().max(1e9),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Код валюты: RUB, EUR, USD…').refine(v => {
    try { return Intl.supportedValuesOf('currency').includes(v); } catch { return false; }
  }, 'Неизвестная валюта'),
  country: required(100), store: required(200), sourceUrl: z.union([z.literal(''), httpUrl]).default(''),
  observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
    const date = new Date(`${v}T00:00:00Z`);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === v &&
      v <= editorialToday();
  }, 'Укажите существующую дату не позднее сегодняшней'),
  packageQuantity: z.number().positive().max(1e6),
  packageUnit: z.enum(['kg', 'g', 'piece']),
  notes: text(2000).default(''),
  offerConditions: text(2000).default(''),
}).strict().superRefine((data, ctx) => {
  if (data.sourceType === 'internet' && !data.sourceUrl)
    ctx.addIssue({ code: 'custom', path: ['sourceUrl'], message: 'Для интернет-цены нужна ссылка на источник' });
});
export const editorialSchemas = { video: videoDataSchema, cheese: cheeseDataSchema, price: priceDataSchema };
export type EditorialKind = typeof editorialKinds[number];
export type VideoData = z.infer<typeof videoDataSchema>;
export type CheeseData = z.infer<typeof cheeseDataSchema>;
export type PriceData = z.infer<typeof priceDataSchema>;
export type EditorialData = VideoData | CheeseData | PriceData;
export interface EditorialEntry {
  id: string; kind: EditorialKind; data: EditorialData; revision: number;
  moderation: 'pending' | 'approved' | 'rejected' | null;
  moderationNote: string; createdBy: string; updatedBy: string;
  createdAt: string; updatedAt: string;
  publication: { publishedAt: string; publishedRevision: number } | null;
}
export function pricePerKg(data: PriceData): number | null {
  if (data.packageUnit === 'piece') return null;
  return data.price / (data.packageQuantity * (data.packageUnit === 'g' ? 0.001 : 1));
}
