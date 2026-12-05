import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createClient, type ApiClient, type UiRegions } from '../api';

/** 未分组的设备与主机都落在这一组。 */
export const DEFAULT_REGION = 'Default';

/**
 * 旧版本把分组存在这个键里。
 *
 * <p>升级后第一次打开界面时，若后端还没存过分组，就把浏览器里的旧数据推上去，
 * 用户不必重新分组。</p>
 */
const LEGACY_STORAGE_KEY = 'secs.ui.regions';

interface RegionStore {
  /** 用户显式建过的分组名。 */
  names: string[];
  /** 配置文件名 → 分组；没写的按 Default 处理。 */
  devices: Record<string, string>;
  /** 主机实例 id → 分组；没写的按 Default 处理。 */
  hosts: Record<string, string>;
}

const DEFAULT_STORE: RegionStore = { names: [DEFAULT_REGION], devices: {}, hosts: {} };

export interface RegionsState {
  /** 全部分组名（Default 永远在第一位）。 */
  names: readonly string[];
  deviceRegion: (configName: string) => string;
  hostRegion: (hostId: string) => string;
  setDeviceRegion: (configName: string, region: string) => void;
  setHostRegion: (hostId: string, region: string) => void;
  addRegion: (name: string) => void;
}

/** 区域端点只需要这两个方法：测试可以直接塞一个假的进来。 */
type RegionsClient = Pick<ApiClient, 'regions' | 'saveRegions'>;

/**
 * 分组名清洗。
 *
 * <p>存下来的东西不一定是自己写进去的：别的脚本、旧的版本、手改的库都可能
 * 塞进来一个数字或对象。这里只认字符串，其它一律当空串——
 * 以前直接 {@code value.trim()}，一个 {@code {"devices":{"x":123}}} 的坏数据
 * 就能让整个界面在渲染时崩掉。</p>
 */
function cleanName(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, 32);
}

/** 存下来的结构也可能是坏的：逐个字段兜住，别让渲染期抛错。 */
function normalize(store: unknown): RegionStore {
  const source = (store !== null && typeof store === 'object' ? store : {}) as Partial<RegionStore>;
  const names = Array.isArray(source.names)
    ? source.names.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
    : [];
  const devices = source.devices !== null && typeof source.devices === 'object' ? source.devices : {};
  const hosts = source.hosts !== null && typeof source.hosts === 'object' ? source.hosts : {};
  return { names, devices, hosts };
}

/** 一组映射是不是空的（含"只有 Default 目录"）。 */
function isEmpty(store: RegionStore): boolean {
  return Object.keys(store.devices).length === 0
    && Object.keys(store.hosts).length === 0
    && store.names.every((name) => cleanName(name) === '' || cleanName(name) === DEFAULT_REGION);
}

/** 后端返回的形状 → 本地结构（字段类型不对时按没分组处理）。 */
function fromServer(view: UiRegions): RegionStore {
  return normalize({ names: view.names, devices: view.devices, hosts: view.hosts });
}

/**
 * 本地结构 → 后端形状。
 *
 * <p>Default 恒在第一位；归属里出现、目录里没有的分组也补进去，
 * 界面的分组下拉才看得到它。</p>
 */
function toServer(store: RegionStore): UiRegions {
  const names = Array.from(new Set([
    DEFAULT_REGION,
    ...store.names.map(cleanName).filter((name) => name !== ''),
    ...Object.values(store.devices).map(cleanName).filter((name) => name !== ''),
    ...Object.values(store.hosts).map(cleanName).filter((name) => name !== ''),
  ]));
  return { names, devices: { ...store.devices }, hosts: { ...store.hosts } };
}

/** 读旧版 localStorage 里的分组；没有或坏了返回 {@code null}。 */
function readLegacy(): RegionStore | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw === null) {
      return null;
    }
    const store = normalize(JSON.parse(raw) as unknown);
    return isEmpty(store) ? null : store;
  } catch {
    return null;
  }
}

/** 清掉旧键：数据已经在后端，留着只会在下次启动时又被读一遍。 */
function clearLegacy(): void {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    /* 浏览器禁用本地存储：本来就没有旧数据可清 */
  }
}

/**
 * 设备/主机的区域分组。
 *
 * <p>分组是"界面怎么组织设备"的偏好，不是设备本身的定义：它落在 config.db 的
 * ui_preference 里，与设备配置同库备份，换一台机器打开界面也能看到同一份分组。</p>
 *
 * <p>改动先乐观生效再串行落库：批量给十台设备分组时，PUT 按发生顺序发出，
 * 后到的旧快照不会盖掉新分组。保存失败会拉回服务端的版本并记一条错误，
 * 不让界面显示一个其实没存上的分组。</p>
 */
export function useRegions(client?: RegionsClient): RegionsState {
  const api = useMemo(() => client ?? createClient(), [client]);
  const [store, setStore] = useState<RegionStore>(DEFAULT_STORE);
  const storeRef = useRef<RegionStore>(DEFAULT_STORE);
  /** 用户改过之后，晚到的加载结果不能把它盖回去。 */
  const dirtyRef = useRef(false);
  /** 写请求串行化，避免并发 PUT 乱序覆盖。 */
  const writeChain = useRef<Promise<void>>(Promise.resolve());

  const apply = useCallback((next: RegionStore) => {
    const normalized = normalize(next);
    storeRef.current = normalized;
    setStore(normalized);
  }, []);

  const load = useCallback(async () => {
    try {
      const remote = fromServer(await api.regions());
      if (!dirtyRef.current) {
        const legacy = readLegacy();
        if (legacy !== null && isEmpty(remote)) {
          /* 后端还没存过、浏览器里却有旧分组：推上去，升级后分组不丢 */
          apply(legacy);
          try {
            await api.saveRegions(toServer(legacy));
            clearLegacy();
          } catch (error) {
            console.error('把浏览器里的区域分组保存到后端失败', error);
          }
          return;
        }
        if (legacy !== null) {
          /* 后端已有分组：以它为准，旧键留着也没有意义 */
          clearLegacy();
        }
        apply(remote);
      }
    } catch (error) {
      /* 后端不可达：先按默认分组显示，下一次打开界面再拉 */
      console.error('加载区域分组失败，按默认分组显示', error);
    }
  }, [api, apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = useCallback((next: RegionStore) => {
    writeChain.current = writeChain.current
      .catch(() => undefined)
      .then(() => api.saveRegions(toServer(next)))
      .catch((error) => {
        console.error('保存区域分组失败', error);
        dirtyRef.current = false;
        /* 没存上就把界面拉回服务端的版本，别让用户以为已经保存 */
        void load();
      });
  }, [api, load]);

  const change = useCallback((mutate: (base: RegionStore) => RegionStore) => {
    const next = normalize(mutate(storeRef.current));
    dirtyRef.current = true;
    apply(next);
    persist(next);
  }, [apply, persist]);

  const names = useMemo(() => Array.from(new Set([
    DEFAULT_REGION,
    ...store.names.map(cleanName).filter((name) => name !== ''),
    ...Object.values(store.devices).map(cleanName).filter((name) => name !== ''),
    ...Object.values(store.hosts).map(cleanName).filter((name) => name !== ''),
  ])), [store]);

  const deviceRegion = useCallback(
    (configName: string) => cleanName(store.devices[configName] ?? '') || DEFAULT_REGION,
    [store.devices],
  );
  const hostRegion = useCallback(
    (hostId: string) => cleanName(store.hosts[hostId] ?? '') || DEFAULT_REGION,
    [store.hosts],
  );

  const setDeviceRegion = useCallback((configName: string, region: string) => {
    const name = cleanName(region) || DEFAULT_REGION;
    change((base) => ({
      ...base,
      names: base.names.includes(name) ? base.names : [...base.names, name],
      devices: { ...base.devices, [configName]: name },
    }));
  }, [change]);

  const setHostRegion = useCallback((hostId: string, region: string) => {
    const name = cleanName(region) || DEFAULT_REGION;
    change((base) => ({
      ...base,
      names: base.names.includes(name) ? base.names : [...base.names, name],
      hosts: { ...base.hosts, [hostId]: name },
    }));
  }, [change]);

  const addRegion = useCallback((name: string) => {
    const value = cleanName(name);
    if (value === '') {
      return;
    }
    change((base) => (
      base.names.includes(value) ? base : { ...base, names: [...base.names, value] }
    ));
  }, [change]);

  return { names, deviceRegion, hostRegion, setDeviceRegion, setHostRegion, addRegion };
}
