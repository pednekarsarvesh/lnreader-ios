import { requireNativeModule } from 'expo-modules-core';

export type ReadDirResult = {
  name: string;
  path: string;
  isDirectory: boolean;
};

export type DirectorySelection = {
  uri: string;
  name: string;
};

export type FileCopyResult = {
  uri: string;
  size: number;
};

export type DirectoryFileEntry = {
  name: string;
  path: string;
  uri: string;
  relativePath: string;
  size: number;
  modifiedAt: number;
};

type NativeFileModule = {
  DocumentDirectoryPath: string;
  ExternalDirectoryPath: string;
  ExternalCachesDirectoryPath: string;
  BundleResourcePath?: string;
  AppContainerPath?: string;
  createDocument(filename: string, mimeType: string): Promise<string>;
  pickDocument(mimeType: string): Promise<string>;
  pickDocuments?(
    mimeType: string,
    allowMultiple: boolean,
  ): Promise<DirectoryFileEntry[]>;
  pickDirectory(): Promise<DirectorySelection>;
  writeFile(path: string, content: string): Promise<void>;
  readFile(path: string): Promise<string>;
  readFileSync?(path: string): string | null;
  readFileBase64Sync?(path: string): string | null;
  fileSize(path: string): Promise<number>;
  copyFile(filepath: string, destPath: string): Promise<void>;
  copyFileToDirectory(
    sourcePath: string,
    directoryUri: string,
    fileName: string,
    mimeType: string,
    replace: boolean,
  ): Promise<FileCopyResult>;
  moveFile(filepath: string, destPath: string): Promise<void>;
  exists(filepath: string): Promise<boolean>;
  mkdir(filepath: string): Promise<void>;
  unlink(filepath: string): Promise<void>;
  readDir(directory: string): Promise<ReadDirResult[]>;
  listDirectoryFiles?(
    directory: string,
    extensions: string[],
    recursive: boolean,
  ): Promise<DirectoryFileEntry[]>;
  downloadFile(
    url: string,
    destPath: string,
    method: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<void>;
};

export default requireNativeModule<NativeFileModule>('NativeFile');
