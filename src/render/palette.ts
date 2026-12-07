import { Biome, LAND_BIOMES, type LandBiome } from '../core/biomes'
import type { Theme } from '../core/settings'

export interface Palette {
  paper: string
  ink: string
  /** Deep maritime ink for sea/ocean labels. */
  seaInk: string
  river: string
  /** 'r,g,b' sem espaços (mantém o SVG headless idêntico). */
  waterRgb: string
  waterAlpha: number
  /** Ondulações do litoral ('r,g,b' sem espaços). */
  hatchRgb: string
  /** Fronteira dos reinos (rgba). */
  border: string
  /** Margem da moldura (rgba). */
  mount: string
  /** Lado escuro das montanhas (rgba). */
  shadow: string
  /** Seleção no mapa (rótulos, marcadores, rotas, rios). */
  selected: string
  /** Miolo de montanhas e colinas; só difere do papel onde o papel se confunde com a água. */
  mountainFill: string
  roadInk: string
  trailInk: string
  seaRouteInk: string
  treeFill: string
  magicFill: string
  crystalFill: string
  mushroomFill: string
  /** Soft watercolor tones per land biome (they also make the legend). */
  biomes: Record<LandBiome, string>
  /** × opacidade do pergaminho (canvas 0.6, headless 0.58). */
  biomeStrength: number
  /** Atlas político: pinta reinos ignorando a camada tint. */
  kingdomsAlways: boolean
  /** × opacidade do pergaminho (canvas 0.25, headless 0.28). */
  kingdomStrength: number
  /** P&B: state.color vira cinza só no desenho. */
  gray: boolean
  texture: {
    blotchRgb: string
    dark: string
    light: string
    vignetteRgb: string
    vignetteAlpha: number
  } | null
}

/** Converts a #rrggbb color to grayscale hex using Rec. 601 luma (0.299/0.587/0.114). */
export const toGray = (hex: string): string => {
  const n = Number.parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const l = Math.round(0.299 * r + 0.587 * g + 0.114 * b)
  const h = l.toString(16).padStart(2, '0')
  return `#${h}${h}${h}`
}

const PARCHMENT_BIOMES: Record<LandBiome, string> = {
  [Biome.Snow]: '#f7f5ef',
  [Biome.Tundra]: '#c9c2a6',
  [Biome.Taiga]: '#8ea07c',
  [Biome.Forest]: '#9db27a',
  [Biome.Grassland]: '#d6d19a',
  [Biome.Desert]: '#e9c88a',
  [Biome.Swamp]: '#94a38a',
  [Biome.MagicForest]: '#6fbf9a',
  [Biome.CursedLand]: '#7e6b86',
  [Biome.CrystalField]: '#a8d5e2',
  [Biome.MushroomForest]: '#c98f8f',
}

export const PALETTES: Record<Theme, Palette> = {
  parchment: {
    paper: '#f1e4c3',
    ink: '#3b2a1a',
    seaInk: '#2c4657',
    river: '#4a6378',
    waterRgb: '96,122,128',
    waterAlpha: 0.2,
    hatchRgb: '59,42,26',
    border: 'rgba(110, 35, 25, 0.75)',
    mount: 'rgba(110, 70, 30, 0.10)',
    shadow: 'rgba(59, 42, 26, 0.28)',
    selected: '#9c2f1f',
    mountainFill: '#f1e4c3',
    roadInk: '#6e4726',
    trailInk: '#7a5838',
    seaRouteInk: 'rgba(44, 70, 87, 0.65)',
    treeFill: '#c9c79a',
    magicFill: '#a9d9c0',
    crystalFill: '#b5dcec',
    mushroomFill: '#d9a39c',
    biomes: PARCHMENT_BIOMES,
    biomeStrength: 1,
    kingdomsAlways: false,
    kingdomStrength: 1,
    gray: false,
    texture: {
      blotchRgb: '150,110,60',
      dark: 'rgba(90, 60, 30, 0.07)',
      light: 'rgba(255, 250, 235, 0.10)',
      vignetteRgb: '110,70,30',
      vignetteAlpha: 0.28,
    },
  },
  nautical: {
    paper: '#eef1ea',
    ink: '#1d3a52',
    seaInk: '#1f5f87',
    river: '#3d7aa6',
    waterRgb: '64,128,170',
    waterAlpha: 0.28,
    hatchRgb: '29,58,82',
    border: 'rgba(140, 40, 40, 0.7)',
    mount: 'rgba(29, 58, 82, 0.08)',
    shadow: 'rgba(29, 58, 82, 0.22)',
    selected: '#9c2f1f',
    mountainFill: '#eef1ea',
    roadInk: '#5a4a3a',
    trailInk: '#7a6a58',
    seaRouteInk: 'rgba(150, 40, 40, 0.7)',
    treeFill: '#d8dcc2',
    magicFill: '#bfe0d0',
    crystalFill: '#cfe6ef',
    mushroomFill: '#e3c3bd',
    biomes: {
      [Biome.Snow]: '#f7f7f2',
      [Biome.Tundra]: '#e2dfcf',
      [Biome.Taiga]: '#c9d2b8',
      [Biome.Forest]: '#cfd8b5',
      [Biome.Grassland]: '#ebe5c4',
      [Biome.Desert]: '#f0dcb0',
      [Biome.Swamp]: '#c8d0bd',
      [Biome.MagicForest]: '#b9dcc8',
      [Biome.CursedLand]: '#c4b8c9',
      [Biome.CrystalField]: '#cfe3ea',
      [Biome.MushroomForest]: '#e2c5c2',
    },
    biomeStrength: 0.8,
    kingdomsAlways: false,
    kingdomStrength: 1,
    gray: false,
    texture: {
      blotchRgb: '120,140,150',
      dark: 'rgba(40, 60, 80, 0.05)',
      light: 'rgba(255, 255, 255, 0.10)',
      vignetteRgb: '60,90,110',
      vignetteAlpha: 0.12,
    },
  },
  dark: {
    paper: '#1f232b',
    ink: '#d9cba8',
    seaInk: '#9fc0cf',
    river: '#6f9bb5',
    waterRgb: '10,20,32',
    waterAlpha: 0.35,
    hatchRgb: '200,185,150',
    border: 'rgba(240, 130, 105, 0.9)',
    mount: 'rgba(0, 0, 0, 0.25)',
    shadow: 'rgba(0, 0, 0, 0.35)',
    selected: '#ef6a4f',
    mountainFill: '#6b6359',
    roadInk: '#c79a64',
    trailInk: '#a88763',
    seaRouteInk: 'rgba(159, 192, 207, 0.65)',
    treeFill: '#3e4a35',
    magicFill: '#2f6b55',
    crystalFill: '#3d6878',
    mushroomFill: '#6b3f3f',
    biomes: {
      [Biome.Snow]: '#5f656e',
      [Biome.Tundra]: '#5d5a4c',
      [Biome.Taiga]: '#34442f',
      [Biome.Forest]: '#3e5530',
      [Biome.Grassland]: '#5b5a38',
      [Biome.Desert]: '#6e5a36',
      [Biome.Swamp]: '#3a4438',
      [Biome.MagicForest]: '#2f6b55',
      [Biome.CursedLand]: '#4a3a55',
      [Biome.CrystalField]: '#3d6878',
      [Biome.MushroomForest]: '#6b3f3f',
    },
    biomeStrength: 1,
    kingdomsAlways: false,
    kingdomStrength: 1,
    gray: false,
    texture: {
      blotchRgb: '0,0,0',
      dark: 'rgba(0, 0, 0, 0.12)',
      light: 'rgba(255, 255, 255, 0.04)',
      vignetteRgb: '0,0,0',
      vignetteAlpha: 0.45,
    },
  },
  political: {
    paper: '#f6f1e3',
    ink: '#2b2b33',
    seaInk: '#2a5a7a',
    river: '#16406a',
    waterRgb: '150,190,215',
    waterAlpha: 0.45,
    hatchRgb: '60,100,130',
    border: 'rgba(40, 30, 40, 0.85)',
    mount: 'rgba(40, 40, 50, 0.08)',
    shadow: 'rgba(43, 43, 51, 0.25)',
    selected: '#9c2f1f',
    mountainFill: '#f6f1e3',
    roadInk: '#7a4a2a',
    trailInk: '#5a3c22',
    seaRouteInk: 'rgba(42, 90, 122, 0.8)',
    treeFill: '#c9c79a',
    magicFill: '#a9d9c0',
    crystalFill: '#b5dcec',
    mushroomFill: '#d9a39c',
    biomes: PARCHMENT_BIOMES,
    biomeStrength: 0.35,
    kingdomsAlways: true,
    kingdomStrength: 2.4,
    gray: false,
    texture: {
      blotchRgb: '150,140,120',
      dark: 'rgba(60, 50, 40, 0.04)',
      light: 'rgba(255, 255, 255, 0.08)',
      vignetteRgb: '90,80,60',
      vignetteAlpha: 0.1,
    },
  },
  print: {
    paper: '#ffffff',
    ink: '#000000',
    seaInk: '#333333',
    river: '#444444',
    waterRgb: '0,0,0',
    waterAlpha: 0.06,
    hatchRgb: '0,0,0',
    border: 'rgba(0, 0, 0, 0.8)',
    mount: 'rgba(0, 0, 0, 0)',
    shadow: 'rgba(0, 0, 0, 0.25)',
    selected: '#9c2f1f',
    mountainFill: '#ffffff',
    roadInk: '#222222',
    trailInk: '#555555',
    seaRouteInk: 'rgba(0, 0, 0, 0.6)',
    treeFill: '#c2c2c2',
    magicFill: '#c8c8c8',
    crystalFill: '#d2d2d2',
    mushroomFill: '#b2b2b2',
    biomes: Object.fromEntries(LAND_BIOMES.map((b) => [b, toGray(PARCHMENT_BIOMES[b])])) as Record<LandBiome, string>,
    biomeStrength: 0.6,
    kingdomsAlways: false,
    kingdomStrength: 1,
    gray: true,
    texture: null,
  },
}

export const PARCHMENT: Palette = PALETTES.parchment

// shortcut: paleta ativa global em vez de parâmetro; vale porque todo desenho é síncrono — se algum desenho passar a ter await no meio, passar Palette por parâmetro.
export const pal: Palette = { ...PARCHMENT }

export function applyTheme(theme: Theme): void {
  Object.assign(pal, PALETTES[theme])
}
