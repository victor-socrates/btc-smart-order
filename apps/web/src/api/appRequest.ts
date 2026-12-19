import axios from 'axios';

/** 前端只请求本站 /api，跨域与行情源选择都由 api 负责 */
export const api = axios.create({
  baseURL: '/api',
  timeout: 15_000,
});

api.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      const payload = error.response?.data as { message?: unknown } | undefined;
      const raw = payload?.message ?? error.message;
      const message = Array.isArray(raw) ? raw.join('；') : String(raw);
      return Promise.reject(new Error(message || '请求失败'));
    }
    return Promise.reject(error instanceof Error ? error : new Error('请求失败'));
  },
);
