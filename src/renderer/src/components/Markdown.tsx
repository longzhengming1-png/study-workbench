import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { normalizeMathDelimiters } from '../lib/markdown'

const components: Components = {
  a({ href, children, ...props }) {
    const url = typeof href === 'string' ? href : ''
    const isExternal = /^https?:\/\//i.test(url)
    return (
      <a
        {...props}
        href={url || undefined}
        title={url || undefined}
        onClick={(event) => {
          event.preventDefault()
          if (isExternal) void window.api.openExternal(url)
        }}
      >
        {children}
      </a>
    )
  }
}

export default function Markdown({ content }: { content: string }): React.JSX.Element {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
        components={components}
      >
        {normalizeMathDelimiters(content)}
      </ReactMarkdown>
    </div>
  )
}
