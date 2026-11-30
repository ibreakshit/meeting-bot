import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import config, { NODE_ENV } from '../config';
import { Storage } from '@google-cloud/storage';
import { Logger } from 'winston';

interface UploadOption {
  skipTimestamp?: boolean;
}

const storage = new Storage();

async function uploadImageToGCP(
  fileName: string,
  buffer: Buffer,
  logger: Logger
): Promise<void> {
  try {
    const bucket = storage.bucket(config.miscStorageBucket ?? '');
    const file = bucket.file(fileName);
    await file.save(buffer);
  } catch (error) {
    logger.error('Error uploading buffer:', error);
  }
}

export const uploadDebugImage = async (
  buffer: Buffer,
  fileName: string,
  userId: string,
  logger: Logger,
  botId?: string,
  opts?: UploadOption
) => {
  try {
    const bot = botId ?? 'bot';
    const now = opts?.skipTimestamp ? '' : `-${new Date().toISOString()}`;
    if (NODE_ENV === 'development') {
      const directory = join('debug-videos', `user-${encodeURIComponent(userId)}`, `bot-${encodeURIComponent(bot)}`);
      const path = join(directory, `${encodeURIComponent(fileName)}${now}.png`);
      await mkdir(directory, { recursive: true });
      await writeFile(path, buffer);
      logger.info('Debug image saved locally', { path });
      return;
    }
    logger.info('Begin upload Debug Image', userId);
    if (!config.miscStorageBucket) {
      logger.error('Developer TODO: Add .env value for GCP_MISC_BUCKET', userId);
      return;
    }
    const qualifiedFile = `${config.miscStorageFolder}/${userId}/${bot}/${fileName}${now}.png`;
    await uploadImageToGCP(qualifiedFile, buffer, logger);
    logger.info(`Debug Image File uploaded successfully: ${fileName}`, userId);
  } catch (err) {
    logger.error('Error uploading debug image:', userId, err);
  }
};
