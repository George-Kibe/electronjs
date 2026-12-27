import { api } from './api';
import { codecPort } from './codec';

/** A port to a codec-host colour conversion, or null if it cannot be had. */
export async function conversionPort(): Promise<MessagePort | null> {
  try {
    const { requestId } = await api.codec.convert();
    return await codecPort(requestId);
  } catch {
    return null;
  }
}
