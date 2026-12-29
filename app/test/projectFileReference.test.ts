import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownUrlTransform } from '../src/renderer/src/markdownUrlTransform.ts'
import { markdownFileReference } from '../src/renderer/src/fileReferencePresentation.ts'

test('parses Markdown file destinations without hard-coding repository names', () => {
  assert.deepEqual(markdownFileReference('answer.ts:2'), { path: 'answer.ts', line: 2 })
  assert.equal(markdownUrlTransform('answer.ts:2', 'href'), 'answer.ts:2')
  assert.equal(markdownUrlTransform('file:///tmp/report.md', 'href'), 'file:///tmp/report.md')
  assert.equal(markdownUrlTransform('file:///tmp/private.png', 'src'), '')
  assert.equal(markdownUrlTransform('javascript:alert(1)', 'href'), '')
  assert.deepEqual(markdownFileReference('/Users/example/project/app/src/View.tsx:389'), {
    path: '/Users/example/project/app/src/View.tsx',
    line: 389,
  })
  assert.deepEqual(markdownFileReference('src/auth.js:17:4'), {
    path: 'src/auth.js',
    line: 17,
    column: 4,
  })
  assert.deepEqual(markdownFileReference('README.md#L8C2'), {
    path: 'README.md',
    line: 8,
    column: 2,
  })
  assert.deepEqual(markdownFileReference('file:///Users/example/My%20Project/main.rs#L12'), {
    path: '/Users/example/My Project/main.rs',
    line: 12,
  })
  assert.equal(markdownFileReference('https://example.com/file.ts'), null)
  assert.equal(markdownFileReference('#overview'), null)
})
