import fallbackGameData from './game-data.json';
import type { RawGameData } from './real';

/** 游戏页用户脚本提取、天机阁页面缓存的静态游戏数据。 */
export interface GameDataEnvelope {
  kind: 'xxidle-game-data';
  version: 1;
  /** 由游戏入口脚本和 island-chores chunk 文件名组成。 */
  fingerprint: string;
  capturedAt: number;
  data: RawGameData;
}

export const GAME_DATA_STORAGE_KEY = 'tianji-game-data-v1';
const BRIDGE_GET_EVENT = 'tianji-game-data-get';
const BRIDGE_GET_RESPONSE_EVENT = 'tianji-game-data-get-response';

let activeEnvelope: GameDataEnvelope | null = null;

export function isValidGameDataEnvelope(value: unknown): value is GameDataEnvelope {
  if (!value || typeof value !== 'object') return false;
  const envelope = value as Partial<GameDataEnvelope>;
  if (envelope.kind !== 'xxidle-game-data' || envelope.version !== 1) return false;
  if (typeof envelope.fingerprint !== 'string' || !envelope.fingerprint) return false;
  const data = envelope.data;
  if (!data || !Array.isArray(data.items) || data.items.length === 0) return false;
  if (!Array.isArray(data.works) || data.works.length === 0) return false;
  if (!Array.isArray(data.farms)) return false;
  return true;
}

function readLocalEnvelope(): GameDataEnvelope | null {
  try {
    const raw = window.localStorage.getItem(GAME_DATA_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidGameDataEnvelope(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
}

function writeLocalEnvelope(envelope: GameDataEnvelope): void {
  try {
    window.localStorage.setItem(GAME_DATA_STORAGE_KEY, JSON.stringify(envelope));
  } catch (error) {
    // 存储配额不足时仍用内存中的数据，下次打开页面再通过 GM 桥读取。
  }
}

export function getActiveGameData(): RawGameData {
  if (activeEnvelope) return activeEnvelope.data;
  return fallbackGameData as unknown as RawGameData;
}

export function getActiveGameDataEnvelope(): GameDataEnvelope | null {
  return activeEnvelope;
}

/** 优先使用游戏当前导出的变体商人价；没有动态数据时回退到物品自身价格。 */
export function getVariantMerchantPrice(itemId: string): number | undefined {
  const value = activeEnvelope?.data.variantPrices?.[itemId];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function requestBridgeGameData(timeoutMs = 1200): Promise<GameDataEnvelope | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = `game-data-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    const finish = (value: GameDataEnvelope | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      document.removeEventListener(BRIDGE_GET_RESPONSE_EVENT, onResponse);
      resolve(value);
    };
    const onResponse = (event: Event) => {
      let reply: { source?: string; id?: string; gameData?: unknown } | null = null;
      try {
        reply = JSON.parse(String((event as CustomEvent).detail || ''));
      } catch (error) {
        return;
      }
      if (!reply || reply.source !== 'tianji-script' || reply.id !== id) return;
      finish(isValidGameDataEnvelope(reply.gameData) ? reply.gameData : null);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    document.addEventListener(BRIDGE_GET_RESPONSE_EVENT, onResponse);
    document.dispatchEvent(new CustomEvent(BRIDGE_GET_EVENT, {
      detail: JSON.stringify({ source: 'tianji-site', id }),
    }));
  });
}

/**
 * 必须在 App（以及 seed.ts）首次 import 之前调用。
 * 有本地缓存就直接使用；没有则通过站点侧用户脚本读取 GM 中的最新数据。
 */
export async function loadRuntimeGameData(): Promise<void> {
  try {
    const local = readLocalEnvelope();
    if (local) {
      activeEnvelope = local;
      return;
    }
    if (!(window as unknown as { __TIANJI_SITE__?: unknown }).__TIANJI_SITE__) return;
    const remote = await requestBridgeGameData();
    if (remote) {
      activeEnvelope = remote;
      writeLocalEnvelope(remote);
    }
  } catch (error) {
    // 读缓存失败时继续使用内置兜底数据，不能阻塞页面渲染。
  }
}
