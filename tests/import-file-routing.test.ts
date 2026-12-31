/**
 * The import dialog returns two different payloads: UTF-8 text for a
 * bibliography preview, untouched bytes for a PDF that has to reach the
 * server. These cases hold that split and the wiring behind it.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  isPdfImportFileName,
  splitPickedImportFiles,
  type PickedImportFile
} from '../shared/importFileRules'
import { translatedKeys } from '../src/lib/i18n'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

const bytesOf = (n: number): ArrayBuffer => new Uint8Array(n).buffer

describe('a picked file is routed by its name', () => {
  it('recognises a PDF in any letter case', () => {
    for (const name of ['paper.pdf', 'Paper.PDF', 'A.Pdf', '.pdf']) {
      expect(isPdfImportFileName(name)).toBe(true)
    }
  })

  it('does not mistake a bibliography or a doubled extension for a PDF', () => {
    for (const name of [
      'refs.bib', 'refs.bibtex', 'refs.ris', 'refs.xml', 'refs.enw',
      'refs.txt', 'paper.pdf.txt', 'pdf', 'paper.pdf ', 'paper.pdf.bak'
    ]) {
      expect(isPdfImportFileName(name)).toBe(false)
    }
  })

  it('the detector can see a wrong rule before being trusted', () => {
    const alwaysPdf = (_name: string) => true
    expect(alwaysPdf('refs.bib')).toBe(true)
    expect(isPdfImportFileName('refs.bib')).toBe(false)
  })
})

describe('the two payloads are split without losing either', () => {
  it('keeps both kinds in the order they were returned', () => {
    const pdfBytes = bytesOf(4)
    const files: PickedImportFile[] = [
      { name: 'a.bib', text: '@article{a}' },
      { name: 'b.pdf', bytes: pdfBytes },
      { name: 'c.ris', text: 'TY  - JOUR' },
      { name: 'd.PDF', bytes: bytesOf(0) }
    ]
    const { pdfs, bibliographies } = splitPickedImportFiles(files)
    expect(pdfs.map((f) => f.name)).toEqual(['b.pdf', 'd.PDF'])
    expect(pdfs[0]?.bytes).toBe(pdfBytes)
    expect(bibliographies.map((f) => f.name)).toEqual(['a.bib', 'c.ris'])
    expect(bibliographies[0]?.text).toBe('@article{a}')
  })

  it('treats an empty PDF as bytes, not as an empty bibliography', () => {
    const { pdfs, bibliographies } = splitPickedImportFiles([
      { name: 'empty.pdf', bytes: bytesOf(0) }
    ])
    expect(pdfs).toHaveLength(1)
    expect(pdfs[0]?.bytes.byteLength).toBe(0)
    expect(bibliographies).toHaveLength(0)
  })

  it('answers nothing for a cancelled dialog', () => {
    expect(splitPickedImportFiles([])).toEqual({ pdfs: [], bibliographies: [] })
  })

  it('the comparison can see a payload being sent down the wrong path', () => {
    const wrong = splitPickedImportFiles([
      { name: 'a.pdf', bytes: bytesOf(1) }
    ])
    expect(wrong.bibliographies).not.toHaveLength(1)
    expect(wrong.pdfs).toHaveLength(1)
  })
})

describe('the wiring keeps one dialog, one rule and one import path', () => {
  it('the dialog offers PDFs and reads them as bytes', () => {
    const source = read('electron/main/ipc/system.ts')
    expect(source).toContain("dialogLabel(labels?.all, '参考文献与 PDF')")
    expect(source).toContain('isPdfImportFileName(name)')
    expect(source).toContain('const raw = await fsp.readFile(p)')
    expect(source).toContain("const text = await fsp.readFile(p, 'utf-8')")
    expect(source).toContain('return { name, text }')
    expect(source).toContain('PICKED_FILE_LANES,')
  })

  it('one dialog in the app serves both the toolbar item and the empty-library button', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('run: () => p.onImportFiles()')
    expect(toolbar).toContain('导入 BibTeX / RIS / EndNote XML / PDF')
    const app = readAppSource(read)
    expect(app).toContain('splitPickedImportFiles(files)')
    expect(app).toContain('if (pdfs.length) await importPickedPdfs(pdfs)')
    expect(app).toContain('if (!bibliographies.length) return')
    expect(app).toContain('onImportFiles={chrome.onImportFiles}')
    expect(app).toContain('onImportFiles: () => void chromeLive.current.openImportFiles()')
    expect(app).toContain("translator('导入 PDF…')")
    expect(app).toContain('const importPdfFiles = async (')
    expect(app).toContain('onImportPdfs={chrome.onImportPdfs}')
    expect(app).toContain('onImportPdfs: (pdfs: PickedImportPdf[]) => chromeLive.current.importPickedPdfs(pdfs)')
    expect(app).toContain('isPdfImportFileName(f.name)')
  })

  it('the contract names the shared file shape once', () => {
    expect(read('src/global.d.ts')).toContain('Promise<PickedImportFiles>')
    expect(read('electron/preload/index.ts')).toContain('Promise<PickedImportFiles>')
  })

  it('an unreadable picked file is named back to the reader', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('return { skipped: name }')
    expect(system).toContain("if ('skipped' in item) skipped.push(boundedSkipSampleName(item.skipped))")
    expect(system).toContain('boundedSkipSampleName, makeSkipSample, recordSkipSample')
    expect(system).toContain('return { files, skipped, overflow }')
    const app = read('src/lib/hooks/useLibraryImport.ts')
    expect(app).toContain('const { files, skipped, overflow } = await userDialogAnswer(window.api.openRefFiles({')
    // The picker itself has no clock; a lost channel used to leave the
    // import button waiting with no failure line and no refusal of a second
    // press. The long neutral ceiling answers through the existing catch.
    expect(app).toContain("import { userDialogAnswer } from '../dialogAnswer'")
    expect(app).toContain("all: translator('参考文献与 PDF')")
    expect(app).toContain("translator('有 {n} 个文件没能读取，已跳过：{names}。请确认文件还在原处、可以读取后重新选择。'")
    expect(translatedKeys()).toContain(
      '有 {n} 个文件没能读取，已跳过：{names}。请确认文件还在原处、可以读取后重新选择。'
    )
  })
})
