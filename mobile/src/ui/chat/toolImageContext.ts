import { createContext } from 'react'
import type { ToolImageLoader } from '../../core/toolImages'

/** The chat page provides the loader of the host it is connected to. */
export const ToolImageLoaderContext = createContext<ToolImageLoader | null>(null)

export type ChatMediaContextValue = {
  sessionId?: string
  workDir?: string | null
  /** 打开工作区内的只读文件预览（相对路径或绝对路径均可，交由页面判定是否在工作区内）。 */
  onOpenFile?(path: string): void
  /** 打开外部网页链接（https:// / http:// / mailto:）。 */
  onOpenUrl?(url: string): void
}

/** 聊天页注入的会话媒体上下文：解析 Markdown 本地图片与工作区文件链接。 */
export const ChatMediaContext = createContext<ChatMediaContextValue>({})
