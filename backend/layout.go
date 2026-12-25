package main

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"encoding/xml"
	"fmt"
	"strconv"
	"strings"
	"unicode"
)

// Page geometry in points: US Letter with résumé margins.
const (
	pageWidth    = 612.0
	pageHeight   = 792.0
	marginSide   = 46.0
	marginTop    = 38.0
	marginBelow  = 38.0
	textWidth    = pageWidth - 2*marginSide
	bulletIndent = 7.0
	bulletText   = 16.0
)

var helvetica = [95]int{
	278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
	556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
	1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
	333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
	556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
}

var helveticaBold = [95]int{
	278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
	556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
	975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
	333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
	611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
}

// asciiFold maps accented Latin letters to the letter they are drawn on,
// for width lookup.
func asciiFold(r rune) rune {
	const from = "ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖØòóôõöøÙÚÛÜùúûüÑñÇçÝýÿ"
	const to = "AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuNnCcYyy"
	if i := strings.IndexRune(from, r); i >= 0 {
		return []rune(to)[len([]rune(from[:i]))]
	}
	return r
}

func helveticaWidth(r rune, bold bool) int {
	table := &helvetica
	if bold {
		table = &helveticaBold
	}
	r = asciiFold(r)
	if r >= 32 && r < 127 {
		return table[r-32]
	}
	switch r {
	case '•':
		return 350
	case '–':
		return 556
	case '—', '…', '‰':
		return 1000
	case '‘', '’', '‚':
		if bold {
			return 278
		}
		return 222
	case '“', '”', '„':
		if bold {
			return 500
		}
		return 333
	case 'Æ', 'Œ':
		return 1000
	case 'æ', 'œ':
		return 889
	case 'ß':
		return 611
	case '€', '£', '¥', '©', '®', '™':
		return 556
	case ' ':
		return 278
	}
	return 556
}

func measure(text string, bold bool, size float64) float64 {
	total := 0
	for _, r := range text {
		total += helveticaWidth(r, bold)
	}
	return float64(total) * size / 1000
}

// ---- Layout ----

type placed struct {
	x, y, size float64
	text       string
	bold       bool
	link       string
	underline  bool
	blue       bool
}

type rule struct{ x1, x2, y float64 }

type pageLayout struct {
	items  []placed
	rules  []rule
	size   float64
	bottom float64
	fits   bool
}

type word struct {
	span
	space bool // a space precedes this word
}

func splitWords(spans []span) []word {
	var out []word
	space := false
	for _, s := range spans {
		start := 0
		runes := []rune(s.text)
		for i := 0; i <= len(runes); i++ {
			if i == len(runes) || runes[i] == ' ' {
				if i > start {
					w := s
					w.text = string(runes[start:i])
					out = append(out, word{w, space})
					space = false
				}
				if i < len(runes) {
					space = true
				}
				start = i + 1
			}
		}
	}
	return out
}

// wrap breaks words into lines no wider than width; first is the width of
// the first line when it differs.
func wrap(words []word, size, first, width float64) [][]word {
	var lines [][]word
	var line []word
	used := 0.0
	limit := first
	for _, w := range words {
		gap := 0.0
		if len(line) > 0 && w.space {
			gap = measure(" ", w.bold, size)
		}
		wide := measure(w.text, w.bold, size)
		if len(line) > 0 && used+gap+wide > limit {
			lines = append(lines, line)
			line, used, gap, limit = nil, 0, 0, width
		}
		line = append(line, w)
		used += gap + wide
	}
	if len(line) > 0 {
		lines = append(lines, line)
	}
	return lines
}

func lineWidth(line []word, size float64) float64 {
	total := 0.0
	for i, w := range line {
		if i > 0 && w.space {
			total += measure(" ", w.bold, size)
		}
		total += measure(w.text, w.bold, size)
	}
	return total
}

func layoutBlocks(blocks []block, body float64) *pageLayout {
	out := &pageLayout{size: body}
	y := marginTop
	scale := body / 10
	emit := func(line []word, x, baseline, size float64) {
		cursor := x
		for i, w := range line {
			if i > 0 && w.space {
				cursor += measure(" ", w.bold, size)
			}
			out.items = append(out.items, placed{cursor, baseline, size, w.text, w.bold, w.link, w.underline, w.blue})
			cursor += measure(w.text, w.bold, size)
		}
	}
	for _, b := range blocks {
		y += b.gap * scale
		switch b.kind {
		case blockGap:
		case blockName:
			size := body * 2
			y += size * 0.95
			for _, line := range wrap(splitWords(b.spans), size, textWidth, textWidth) {
				emit(line, marginSide+(textWidth-lineWidth(line, size))/2, y, size)
				y += size * 1.1
			}
			y -= size * 0.85
		case blockContact:
			// The contact line stays on one line, as résumés print it, down
			// to 8.5 points; longer lines wrap.
			size := body
			for size > 8.5 && lineWidth(splitWords(b.spans), size) > textWidth {
				size -= 0.25
			}
			for _, line := range wrap(splitWords(b.spans), size, textWidth, textWidth) {
				y += size * 1.2
				emit(line, marginSide+(textWidth-lineWidth(line, size))/2, y, size)
			}
			y += size * 0.2
		case blockHeading:
			size := body * 1.12
			y += size * 1.15
			emit(splitWords(b.spans), marginSide, y, size)
			y += size * 0.3
			out.rules = append(out.rules, rule{marginSide, pageWidth - marginSide, y})
			y += body * 0.25
		case blockParagraph, blockEntry, blockSubline:
			size := body
			indent := 0.0
			rightWidth := 0.0
			if b.right != "" {
				rightWidth = measure(b.right, false, size) + size
			}
			lines := wrap(splitWords(b.spans), size, textWidth-rightWidth, textWidth-indent)
			for i, line := range lines {
				y += size * 1.17
				emit(line, marginSide+indent, y, size)
				if i == 0 && b.right != "" {
					out.items = append(out.items, placed{x: pageWidth - marginSide - measure(b.right, false, size), y: y, size: size, text: b.right})
				}
			}
			if len(lines) == 0 && b.right != "" {
				y += size * 1.17
				out.items = append(out.items, placed{x: pageWidth - marginSide - measure(b.right, false, size), y: y, size: size, text: b.right})
			}
		case blockBullet:
			size := body
			lines := wrap(splitWords(b.spans), size, textWidth-bulletText*scale, textWidth-bulletText*scale)
			for i, line := range lines {
				y += size * 1.17
				if i == 0 {
					out.items = append(out.items, placed{x: marginSide + bulletIndent*scale, y: y, size: size, text: "•"})
				}
				emit(line, marginSide+bulletText*scale, y, size)
			}
		}
	}
	out.bottom = y + body*0.3
	out.fits = out.bottom <= pageHeight-marginBelow
	return out
}

// ---- PDF ----

func pdfText(text string) string {
	var out strings.Builder
	out.WriteByte('(')
	for _, r := range text {
		b, ok := winAnsiByte(r)
		if !ok {
			b, ok = winAnsiByte(asciiFold(r))
		}
		if !ok {
			b = '?'
		}
		switch {
		case b == '(' || b == ')' || b == '\\':
			out.WriteByte('\\')
			out.WriteByte(b)
		case b < 32 || b >= 127:
			fmt.Fprintf(&out, "\\%03o", b)
		default:
			out.WriteByte(b)
		}
	}
	out.WriteByte(')')
	return out.String()
}

func num(v float64) string {
	return strconv.FormatFloat(v, 'f', 2, 64)
}

func renderPDF(layout *pageLayout, title, author string) ([]byte, error) {
	var content strings.Builder
	var annots []string
	for _, r := range layout.rules {
		fmt.Fprintf(&content, "0.55 G 0.6 w %s %s m %s %s l S\n", num(r.x1), num(pageHeight-r.y), num(r.x2), num(pageHeight-r.y))
	}
	content.WriteString("0 g\n")
	for _, item := range layout.items {
		font := "F1"
		if item.bold {
			font = "F2"
		}
		baseline := pageHeight - item.y
		if item.blue {
			content.WriteString("0.02 0.27 0.75 rg\n")
		}
		fmt.Fprintf(&content, "BT /%s %s Tf %s %s Td %s Tj ET\n", font, num(item.size), num(item.x), num(baseline), pdfText(item.text))
		width := measure(item.text, item.bold, item.size)
		if item.underline {
			fmt.Fprintf(&content, "0.02 0.27 0.75 RG 0.5 w %s %s m %s %s l S\n", num(item.x), num(baseline-1.4), num(item.x+width), num(baseline-1.4))
		}
		if item.blue {
			content.WriteString("0 g\n")
		}
		if item.link != "" && len(annots) < 40 {
			annots = append(annots, fmt.Sprintf("<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [%s %s %s %s] /A << /S /URI /URI %s >> >>",
				num(item.x), num(baseline-2), num(item.x+width), num(baseline+item.size*0.8), pdfText(item.link)))
		}
	}
	var compressed bytes.Buffer
	writer := zlib.NewWriter(&compressed)
	_, _ = writer.Write([]byte(content.String()))
	if err := writer.Close(); err != nil {
		return nil, err
	}
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %s %s] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R /Annots [%s] >>",
			num(pageWidth), num(pageHeight), strings.Join(annots, " ")),
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
		fmt.Sprintf("<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream", compressed.Len(), compressed.String()),
		fmt.Sprintf("<< /Title %s /Author %s /Producer (ApplyTally) >>", pdfText(title), pdfText(author)),
	}
	var out bytes.Buffer
	out.WriteString("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
	offsets := make([]int, len(objects))
	for i, object := range objects {
		offsets[i] = out.Len()
		fmt.Fprintf(&out, "%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&out, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, len(objects), xref)
	return out.Bytes(), nil
}

// ---- Word ----

func docxEscape(text string) string {
	var out strings.Builder
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, text)
	_ = xml.EscapeText(&out, []byte(text))
	return out.String()
}

func docxRuns(spans []span, halfPoints int) string {
	var out strings.Builder
	for _, s := range spans {
		if s.text == "" {
			continue
		}
		out.WriteString(`<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>`)
		if s.bold {
			out.WriteString(`<w:b/>`)
		}
		if s.blue {
			out.WriteString(`<w:color w:val="0645C0"/>`)
		}
		if s.underline {
			out.WriteString(`<w:u w:val="single"/>`)
		}
		fmt.Fprintf(&out, `<w:sz w:val="%d"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r>`, halfPoints, docxEscape(s.text))
	}
	return out.String()
}

func twips(points float64) int { return int(points * 20) }

func renderDOCX(blocks []block, body float64) ([]byte, error) {
	var doc strings.Builder
	half := int(body * 2)
	scale := body / 10
	// Exact line heights match layoutBlocks; Word's own Arial spacing is
	// taller and pushed full résumés onto a second page.
	line := twips(body * 1.17)
	for _, b := range blocks {
		before := twips(b.gap * scale)
		switch b.kind {
		case blockGap:
			fmt.Fprintf(&doc, `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="exact"/></w:pPr></w:p>`, twips(b.gap*scale))
		case blockName:
			fmt.Fprintf(&doc, `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="exact"/></w:pPr>%s</w:p>`, twips(body*2.4), docxRuns(b.spans, half*2))
		case blockContact:
			size := body
			for size > 8.5 && lineWidth(splitWords(b.spans), size) > textWidth {
				size -= 0.25
			}
			fmt.Fprintf(&doc, `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="%d" w:line="%d" w:lineRule="exact"/></w:pPr>%s</w:p>`,
				twips(size*0.2), twips(size*1.2), docxRuns(b.spans, int(size*2)))
		case blockHeading:
			fmt.Fprintf(&doc, `<w:p><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="8C8C8C"/></w:pBdr><w:spacing w:before="%d" w:after="%d" w:line="%d" w:lineRule="exact"/></w:pPr>%s</w:p>`,
				before, twips(body*0.35), twips(body*1.12*1.3), docxRuns(b.spans, int(float64(half)*1.12)))
		case blockParagraph, blockEntry, blockSubline:
			tab := ""
			right := ""
			if b.right != "" {
				tab = fmt.Sprintf(`<w:tabs><w:tab w:val="right" w:pos="%d"/></w:tabs>`, twips(textWidth))
				right = `<w:r><w:tab/></w:r>` + docxRuns([]span{{text: b.right}}, half)
			}
			keep := ""
			if b.kind == blockEntry {
				keep = `<w:keepNext/>`
			}
			fmt.Fprintf(&doc, `<w:p><w:pPr>%s%s<w:spacing w:before="%d" w:after="0" w:line="%d" w:lineRule="exact"/></w:pPr>%s%s</w:p>`,
				keep, tab, before, line, docxRuns(b.spans, half), right)
		case blockBullet:
			fmt.Fprintf(&doc, `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="%d"/></w:tabs><w:spacing w:before="0" w:after="0" w:line="%d" w:lineRule="exact"/><w:ind w:left="%d" w:hanging="%d"/></w:pPr>%s<w:r><w:tab/></w:r>%s</w:p>`,
				twips(bulletText*scale), line, twips(bulletText*scale), twips((bulletText-bulletIndent)*scale),
				docxRuns([]span{{text: "•"}}, half), docxRuns(b.spans, half))
		}
	}
	document := xml.Header + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` + doc.String() +
		fmt.Sprintf(`<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="%d" w:right="%d" w:bottom="%d" w:left="%d" w:header="300" w:footer="300" w:gutter="0"/></w:sectPr></w:body></w:document>`,
			twips(marginTop), twips(marginSide), twips(marginBelow), twips(marginSide))
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, file := range []struct{ name, content string }{
		{"[Content_Types].xml", contentTypes}, {"_rels/.rels", packageRelationships},
		{"word/document.xml", document}, {"word/_rels/document.xml.rels", docRelationships}, {"word/styles.xml", docStyles},
	} {
		part, err := writer.Create(file.name)
		if err != nil {
			return nil, err
		}
		if _, err := part.Write([]byte(file.content)); err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

const contentTypes = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`
const packageRelationships = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
const docRelationships = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
const docStyles = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`
