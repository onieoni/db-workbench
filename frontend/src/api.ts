// Same contract as the previous page's api(): JSON in and out, the app header on every request, server errors as Error.
export class ApiError extends Error {
  inputType?: string;
}

export async function api<T = unknown>(path: string, body?: unknown, method?: string): Promise<T> {
  const options: RequestInit = {headers: {'X-DB-Workbench': '1'}};
  if (body !== undefined) {
    options.method = method || 'POST';
    options.headers = {...options.headers, 'Content-Type': 'application/json'};
    options.body = JSON.stringify(body);
  } else if (method) {
    options.method = method;
  }
  const response = await fetch('/api' + path, options);
  let value: {error?: string; inputType?: string};
  try {
    value = await response.json();
  } catch {
    throw new ApiError('서버 응답을 읽지 못했습니다. 앱 실행 상태를 확인하세요.');
  }
  if (!response.ok) {
    const error = new ApiError(value.error || '요청을 처리하지 못했습니다.');
    error.inputType = value.inputType;
    throw error;
  }
  return value as T;
}
