"use client";

import { useEffect, useState } from "react";
import {
  QueryCache,
  queryFreshness,
  queryKeys,
} from "../../lib/api/queryCache";
import { privateCache } from "../session/client";
import {
  createAdminWorkspaceApi,
  type AdminProvider,
  type AdminUser,
} from "./liveApi";

export type AdminEntityNameMap = ReadonlyMap<string, string>;

export const EMPTY_ADMIN_NAME_MAP: AdminEntityNameMap = new Map();

export function formatAdminEntityWithId(
  id: string,
  nameMap?: AdminEntityNameMap,
): string {
  const name = nameMap?.get(id)?.trim();
  return name ? `${name} (#${id})` : `#${id}`;
}

export async function loadAdminProviderNameMap(
  options: Readonly<{
    signal?: AbortSignal;
    cache?: QueryCache;
    listProviders?: (
      query?: Record<string, never>,
      reqOptions?: { signal?: AbortSignal },
    ) => Promise<readonly Pick<AdminProvider, "id" | "businessName">[]>;
  }> = {},
): Promise<AdminEntityNameMap> {
  const cache = options.cache ?? privateCache;
  const key = queryKeys.admin.providerLookup();
  const cached = cache.read<AdminEntityNameMap>(key);
  if (cached) return cached;

  const ticket = cache.ticket(key);
  const fetcher =
    options.listProviders ?? createAdminWorkspaceApi({ cache }).listAdminProviders;

  try {
    const providers = await fetcher({}, { signal: options.signal });
    if (options.signal?.aborted) return EMPTY_ADMIN_NAME_MAP;
    const map = new Map<string, string>();
    for (const provider of providers) {
      const name = provider.businessName.trim();
      if (name) map.set(provider.id, name);
    }
    if (!cache.write(ticket, map, queryFreshness.adminLookup)) {
      return EMPTY_ADMIN_NAME_MAP;
    }
    return map;
  } catch {
    return EMPTY_ADMIN_NAME_MAP;
  }
}

export async function loadAdminUserNameMap(
  options: Readonly<{
    signal?: AbortSignal;
    cache?: QueryCache;
    listUsers?: (
      query?: Record<string, never>,
      reqOptions?: { signal?: AbortSignal },
    ) => Promise<readonly Pick<AdminUser, "id" | "fullName">[]>;
  }> = {},
): Promise<AdminEntityNameMap> {
  const cache = options.cache ?? privateCache;
  const key = queryKeys.admin.userLookup();
  const cached = cache.read<AdminEntityNameMap>(key);
  if (cached) return cached;

  const ticket = cache.ticket(key);
  const fetcher =
    options.listUsers ?? createAdminWorkspaceApi({ cache }).listAdminUsers;

  try {
    const users = await fetcher({}, { signal: options.signal });
    if (options.signal?.aborted) return EMPTY_ADMIN_NAME_MAP;
    const map = new Map<string, string>();
    for (const user of users) {
      const name = user.fullName.trim();
      if (name) map.set(user.id, name);
    }
    if (!cache.write(ticket, map, queryFreshness.adminLookup)) {
      return EMPTY_ADMIN_NAME_MAP;
    }
    return map;
  } catch {
    return EMPTY_ADMIN_NAME_MAP;
  }
}

export function useAdminNameLookups(params: Readonly<{
  identity: string | null;
  canFetch: boolean;
  includeProviders: boolean;
  includeUsers: boolean;
}>): Readonly<{
  providerNames: AdminEntityNameMap;
  userNames: AdminEntityNameMap;
}> {
  const { identity, canFetch, includeProviders, includeUsers } = params;
  const [scoped, setScoped] = useState<{
    identity: string | null;
    providerNames: AdminEntityNameMap;
    userNames: AdminEntityNameMap;
  }>({
    identity: null,
    providerNames: EMPTY_ADMIN_NAME_MAP,
    userNames: EMPTY_ADMIN_NAME_MAP,
  });

  useEffect(() => {
    if (!identity || !canFetch) return;
    if (!includeProviders && !includeUsers) return;

    const controller = new AbortController();
    let active = true;

    void Promise.all([
      includeProviders
        ? loadAdminProviderNameMap({ signal: controller.signal })
        : Promise.resolve(EMPTY_ADMIN_NAME_MAP),
      includeUsers
        ? loadAdminUserNameMap({ signal: controller.signal })
        : Promise.resolve(EMPTY_ADMIN_NAME_MAP),
    ]).then(([providerNames, userNames]) => {
      if (!active || controller.signal.aborted) return;
      setScoped({ identity, providerNames, userNames });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [identity, canFetch, includeProviders, includeUsers]);

  if (!identity || !canFetch || scoped.identity !== identity) {
    return {
      providerNames: EMPTY_ADMIN_NAME_MAP,
      userNames: EMPTY_ADMIN_NAME_MAP,
    };
  }

  return {
    providerNames: scoped.providerNames,
    userNames: scoped.userNames,
  };
}
