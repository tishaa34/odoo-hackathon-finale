import axios from "axios";
import { toast } from "sonner";
import { QueryClient } from "@tanstack/react-query";
import { useAuth } from "@/stores/auth";
import type { Envelope } from "@/types";
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true },
    mutations: { retry: false },
  },
});
export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "/api/v1",
  timeout: 20000,
});
api.interceptors.request.use((config) => {
  const token = useAuth.getState().token;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
export function errorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data as
      { error?: { message?: string } } | undefined;
    if (body?.error?.message) return body.error.message;
    const messages: Record<number, string> = {
      401: "Your session has expired. Please sign in again.",
      403: "You do not have permission to perform this action.",
      404: "This record could not be found.",
      409: "This record has changed or cannot be updated in its current state. Refresh and try again.",
      422: "Please check the entered values and business requirements.",
      429: "Too many requests. Please wait a moment and try again.",
      500: "The service could not complete your request. Please try again.",
    };
    return (
      messages[error.response?.status ?? 0] ||
      "Cannot reach DealFlow360. Check that the service is running and try again."
    );
  }
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
}
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 401 &&
      !/\/auth(?:\/login|\/signup)?$/.test(error.config?.url ?? "")
    ) {
      if (useAuth.getState().token)
        toast.error("Your session has expired. Please sign in again.");
      useAuth.getState().clear();
      queryClient.clear();
    }
    return Promise.reject(error);
  },
);
export type Params = Record<string, string | number | boolean | undefined>;
export async function get<T>(path: string, params?: Params): Promise<T> {
  return (await api.get<Envelope<T>>(path, { params })).data.data;
}
export async function page<T>(
  path: string,
  params?: Params,
): Promise<Envelope<T[]>> {
  return (await api.get<Envelope<T[]>>(path, { params })).data;
}
export async function all<T>(path: string, params?: Params): Promise<T[]> {
  let current = 1;
  const result: T[] = [];
  for (;;) {
    const response = await page<T>(path, {
      ...params,
      page: current,
      pageSize: 100,
    });
    result.push(...response.data);
    if (!response.meta || current >= response.meta.totalPages) break;
    current++;
  }
  return result;
}
export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  return (await api.post<Envelope<T>>(path, body)).data.data;
}
export async function patch<T>(path: string, body: unknown): Promise<T> {
  return (await api.patch<Envelope<T>>(path, body)).data.data;
}
export async function put<T>(path: string, body: unknown): Promise<T> {
  return (await api.put<Envelope<T>>(path, body)).data.data;
}
export async function remove(path: string): Promise<void> {
  await api.delete(path);
}
