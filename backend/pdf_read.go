package main

import (
	"bytes"
	"compress/zlib"
	"errors"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// A small PDF text extractor for résumés: enough of the format to read text
// from documents exported by word processors and browsers, with every input
// bounded. Scanned (image-only) and encrypted PDFs are refused.

var errPDF = errors.New("Choose a readable PDF résumé under 1 MB. Scanned or password-protected PDFs can't be read; paste the text instead.")

const maxPDFStream = 4 << 20
const maxPDFObjects = 20000
const maxPDFPages = 6

type pdfName string
type pdfRef struct{ num int }
type pdfDict map[pdfName]any
type pdfStream struct {
	dict pdfDict
	data []byte
}

type pdfFile struct {
	data    []byte
	objects map[int]any
	trailer pdfDict
}

// ---- Lexer and parser ----

type pdfLexer struct {
	data []byte
	pos  int
}

func isPDFSpace(c byte) bool {
	return c == ' ' || c == '\n' || c == '\r' || c == '\t' || c == '\f' || c == 0
}

func isPDFDelim(c byte) bool {
	return strings.IndexByte("()<>[]{}/%", c) >= 0
}

func (l *pdfLexer) skip() {
	for l.pos < len(l.data) {
		c := l.data[l.pos]
		if isPDFSpace(c) {
			l.pos++
		} else if c == '%' {
			for l.pos < len(l.data) && l.data[l.pos] != '\n' && l.data[l.pos] != '\r' {
				l.pos++
			}
		} else {
			return
		}
	}
}

type pdfKeyword string

// token returns the next token: a value, a delimiter keyword such as "[" or
// "<<", or an operator keyword. depth bounds nesting.
func (l *pdfLexer) token() (any, error) {
	l.skip()
	if l.pos >= len(l.data) {
		return nil, io.EOF
	}
	c := l.data[l.pos]
	switch {
	case c == '/':
		l.pos++
		start := l.pos
		for l.pos < len(l.data) && !isPDFSpace(l.data[l.pos]) && !isPDFDelim(l.data[l.pos]) {
			l.pos++
		}
		return pdfName(decodeNameEscapes(l.data[start:l.pos])), nil
	case c == '(':
		return l.literal()
	case c == '<':
		if l.pos+1 < len(l.data) && l.data[l.pos+1] == '<' {
			l.pos += 2
			return pdfKeyword("<<"), nil
		}
		l.pos++
		start := l.pos
		for l.pos < len(l.data) && l.data[l.pos] != '>' {
			l.pos++
		}
		hex := l.data[start:l.pos]
		l.pos++
		return decodeHexString(hex), nil
	case c == '>':
		if l.pos+1 < len(l.data) && l.data[l.pos+1] == '>' {
			l.pos += 2
			return pdfKeyword(">>"), nil
		}
		l.pos++
		return nil, errPDF
	case c == '[' || c == ']' || c == '{' || c == '}':
		l.pos++
		return pdfKeyword(string(c)), nil
	case c == ')':
		l.pos++
		return nil, errPDF
	}
	start := l.pos
	for l.pos < len(l.data) && !isPDFSpace(l.data[l.pos]) && !isPDFDelim(l.data[l.pos]) {
		l.pos++
	}
	word := string(l.data[start:l.pos])
	if word == "" {
		l.pos++
		return nil, errPDF
	}
	if number, err := strconv.ParseFloat(word, 64); err == nil && (word[0] == '-' || word[0] == '+' || word[0] == '.' || (word[0] >= '0' && word[0] <= '9')) {
		return number, nil
	}
	switch word {
	case "true":
		return true, nil
	case "false":
		return false, nil
	case "null":
		return nil, nil
	}
	return pdfKeyword(word), nil
}

func decodeNameEscapes(raw []byte) string {
	if !bytes.ContainsRune(raw, '#') {
		return string(raw)
	}
	var out []byte
	for i := 0; i < len(raw); i++ {
		if raw[i] == '#' && i+2 < len(raw) {
			if value, err := strconv.ParseUint(string(raw[i+1:i+3]), 16, 8); err == nil {
				out = append(out, byte(value))
				i += 2
				continue
			}
		}
		out = append(out, raw[i])
	}
	return string(out)
}

func decodeHexString(hex []byte) []byte {
	digits := make([]byte, 0, len(hex))
	for _, c := range hex {
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			digits = append(digits, c)
		}
	}
	if len(digits)%2 == 1 {
		digits = append(digits, '0')
	}
	out := make([]byte, len(digits)/2)
	for i := range out {
		value, _ := strconv.ParseUint(string(digits[2*i:2*i+2]), 16, 8)
		out[i] = byte(value)
	}
	return out
}

func (l *pdfLexer) literal() ([]byte, error) {
	l.pos++
	var out []byte
	depth := 1
	for l.pos < len(l.data) {
		c := l.data[l.pos]
		l.pos++
		switch c {
		case '(':
			depth++
			out = append(out, c)
		case ')':
			depth--
			if depth == 0 {
				return out, nil
			}
			out = append(out, c)
		case '\\':
			if l.pos >= len(l.data) {
				return out, nil
			}
			e := l.data[l.pos]
			l.pos++
			switch e {
			case 'n':
				out = append(out, '\n')
			case 'r':
				out = append(out, '\r')
			case 't':
				out = append(out, '\t')
			case 'b':
				out = append(out, '\b')
			case 'f':
				out = append(out, '\f')
			case '\r':
				if l.pos < len(l.data) && l.data[l.pos] == '\n' {
					l.pos++
				}
			case '\n':
			default:
				if e >= '0' && e <= '7' {
					value := int(e - '0')
					for n := 0; n < 2 && l.pos < len(l.data) && l.data[l.pos] >= '0' && l.data[l.pos] <= '7'; n++ {
						value = value*8 + int(l.data[l.pos]-'0')
						l.pos++
					}
					out = append(out, byte(value))
				} else {
					out = append(out, e)
				}
			}
		default:
			out = append(out, c)
		}
	}
	return out, nil
}

// value parses one complete object, folding "n g R" into a reference.
func (l *pdfLexer) value(depth int) (any, error) {
	if depth > 40 {
		return nil, errPDF
	}
	token, err := l.token()
	if err != nil {
		return nil, err
	}
	return l.finish(token, depth)
}

func (l *pdfLexer) finish(token any, depth int) (any, error) {
	switch t := token.(type) {
	case pdfKeyword:
		switch t {
		case "[":
			var array []any
			for len(array) < 100000 {
				l.skip()
				if l.pos < len(l.data) && l.data[l.pos] == ']' {
					l.pos++
					return l.refs(array), nil
				}
				item, err := l.value(depth + 1)
				if err != nil {
					return nil, err
				}
				array = append(array, item)
			}
			return nil, errPDF
		case "<<":
			dict := pdfDict{}
			for len(dict) < 10000 {
				key, err := l.token()
				if err != nil {
					return nil, err
				}
				if key == pdfKeyword(">>") {
					return dict, nil
				}
				name, ok := key.(pdfName)
				if !ok {
					return nil, errPDF
				}
				item, err := l.value(depth + 1)
				if err != nil {
					return nil, err
				}
				// A reference spans three tokens: number, number, R.
				if number, ok := item.(float64); ok {
					save := l.pos
					if generation, err := l.token(); err == nil {
						if _, ok := generation.(float64); ok {
							if r, err := l.token(); err == nil && r == pdfKeyword("R") {
								dict[name] = pdfRef{int(number)}
								continue
							}
						}
					}
					l.pos = save
				}
				dict[name] = item
			}
			return nil, errPDF
		}
	}
	return token, nil
}

// refs folds "n g R" triples inside arrays.
func (l *pdfLexer) refs(array []any) []any {
	out := array[:0]
	for i := 0; i < len(array); i++ {
		if i+2 < len(array) {
			if n, ok := array[i].(float64); ok {
				if _, ok := array[i+1].(float64); ok && array[i+2] == pdfKeyword("R") {
					out = append(out, pdfRef{int(n)})
					i += 2
					continue
				}
			}
		}
		out = append(out, array[i])
	}
	return out
}

// ---- File structure ----

var pdfObjectStart = regexp.MustCompile(`(?:^|[\r\n\s])(\d{1,7})\s+(\d{1,5})\s+obj\b`)

func parsePDF(data []byte) (*pdfFile, error) {
	if len(data) > maxResumeFile || !bytes.HasPrefix(bytes.TrimLeft(data, "\x00\t\r\n "), []byte("%PDF-")) {
		return nil, errPDF
	}
	f := &pdfFile{data: data, objects: map[int]any{}, trailer: pdfDict{}}
	// Objects are found by scanning rather than through the xref table, which
	// is often damaged; a later definition replaces an earlier one, as in
	// incremental updates.
	matches := pdfObjectStart.FindAllSubmatchIndex(data, maxPDFObjects+1)
	if len(matches) > maxPDFObjects {
		return nil, errPDF
	}
	for _, match := range matches {
		num, _ := strconv.Atoi(string(data[match[2]:match[3]]))
		l := &pdfLexer{data: data, pos: match[1]}
		object, err := l.value(0)
		if err != nil {
			continue
		}
		if dict, ok := object.(pdfDict); ok {
			l.skip()
			if bytes.HasPrefix(data[l.pos:], []byte("stream")) {
				start := l.pos + len("stream")
				if start < len(data) && data[start] == '\r' {
					start++
				}
				if start < len(data) && data[start] == '\n' {
					start++
				}
				end := -1
				if length, ok := dict["Length"].(float64); ok && length >= 0 && start+int(length) <= len(data) &&
					bytes.Contains(data[start+int(length):min(len(data), start+int(length)+32)], []byte("endstream")) {
					end = start + int(length)
				} else if i := bytes.Index(data[start:], []byte("endstream")); i >= 0 {
					end = start + i
					for end > start && (data[end-1] == '\n' || data[end-1] == '\r') {
						end--
					}
				}
				if end < 0 {
					continue
				}
				object = &pdfStream{dict: dict, data: data[start:end]}
			}
		}
		f.objects[num] = object
	}
	for i := 0; i < 64; i++ {
		at := bytes.Index(data[min(len(data), i):], []byte("trailer"))
		if at < 0 {
			break
		}
		l := &pdfLexer{data: data, pos: i + at + len("trailer")}
		if trailer, err := l.value(0); err == nil {
			if dict, ok := trailer.(pdfDict); ok {
				for key, value := range dict {
					f.trailer[key] = value
				}
			}
		}
		i += at + len("trailer")
	}
	// Cross-reference streams carry the trailer keys in their dictionary.
	for _, object := range f.objects {
		if stream, ok := object.(*pdfStream); ok && stream.dict["Type"] == pdfName("XRef") {
			for _, key := range []pdfName{"Root", "Encrypt"} {
				if value, ok := stream.dict[key]; ok {
					f.trailer[key] = value
				}
			}
		}
	}
	if _, encrypted := f.trailer["Encrypt"]; encrypted {
		return nil, errPDF
	}
	f.expandObjectStreams()
	return f, nil
}

func (f *pdfFile) expandObjectStreams() {
	for _, object := range f.objects {
		stream, ok := object.(*pdfStream)
		if !ok || stream.dict["Type"] != pdfName("ObjStm") {
			continue
		}
		data, err := f.decode(stream)
		if err != nil {
			continue
		}
		count, _ := stream.dict["N"].(float64)
		first, _ := stream.dict["First"].(float64)
		if count <= 0 || count > maxPDFObjects || first <= 0 || int(first) > len(data) {
			continue
		}
		header := &pdfLexer{data: data[:int(first)]}
		for i := 0; i < int(count); i++ {
			num, err1 := header.token()
			offset, err2 := header.token()
			n, ok1 := num.(float64)
			o, ok2 := offset.(float64)
			if err1 != nil || err2 != nil || !ok1 || !ok2 || int(first)+int(o) >= len(data) {
				break
			}
			if _, exists := f.objects[int(n)]; exists {
				continue
			}
			l := &pdfLexer{data: data, pos: int(first) + int(o)}
			if value, err := l.value(0); err == nil {
				f.objects[int(n)] = value
			}
		}
	}
}

func (f *pdfFile) resolve(value any) any {
	for depth := 0; depth < 16; depth++ {
		ref, ok := value.(pdfRef)
		if !ok {
			return value
		}
		value = f.objects[ref.num]
	}
	return nil
}

func (f *pdfFile) dict(value any) pdfDict {
	switch v := f.resolve(value).(type) {
	case pdfDict:
		return v
	case *pdfStream:
		return v.dict
	}
	return nil
}

func (f *pdfFile) decode(stream *pdfStream) ([]byte, error) {
	data := stream.data
	var filters []any
	switch filter := f.resolve(stream.dict["Filter"]).(type) {
	case pdfName:
		filters = []any{filter}
	case []any:
		filters = filter
	}
	for _, filter := range filters {
		switch f.resolve(filter) {
		case pdfName("FlateDecode"), pdfName("Fl"):
			reader, err := zlib.NewReader(bytes.NewReader(data))
			if err != nil {
				return nil, errPDF
			}
			out, err := io.ReadAll(io.LimitReader(reader, maxPDFStream+1))
			// A truncated stream still yields readable text up to the damage.
			if len(out) > maxPDFStream || (err != nil && len(out) == 0) {
				return nil, errPDF
			}
			data = out
		default:
			return nil, errPDF
		}
	}
	return data, nil
}

// ---- Fonts ----

type pdfFont struct {
	twoByte  bool
	toUni    map[int]string
	simple   [256]rune
	widths   map[int]float64
	fallback float64
}

func (f *pdfFile) font(value any) *pdfFont {
	dict := f.dict(value)
	font := &pdfFont{widths: map[int]float64{}, fallback: 500}
	for i := range font.simple {
		font.simple[i] = winAnsiRune(byte(i))
	}
	if dict == nil {
		return font
	}
	if dict["Subtype"] == pdfName("Type0") {
		font.twoByte = true
		if descendants, ok := f.resolve(dict["DescendantFonts"]).([]any); ok && len(descendants) > 0 {
			descendant := f.dict(descendants[0])
			if dw, ok := f.resolve(descendant["DW"]).(float64); ok {
				font.fallback = dw
			} else {
				font.fallback = 1000
			}
			if w, ok := f.resolve(descendant["W"]).([]any); ok {
				for i := 0; i+1 < len(w) && len(font.widths) < 70000; {
					start, ok := f.resolve(w[i]).(float64)
					if !ok {
						break
					}
					if list, ok := f.resolve(w[i+1]).([]any); ok {
						for j, item := range list {
							if width, ok := f.resolve(item).(float64); ok {
								font.widths[int(start)+j] = width
							}
						}
						i += 2
					} else if i+2 < len(w) {
						end, _ := f.resolve(w[i+1]).(float64)
						width, _ := f.resolve(w[i+2]).(float64)
						for c := int(start); c <= int(end) && c-int(start) < 70000; c++ {
							font.widths[c] = width
						}
						i += 3
					} else {
						break
					}
				}
			}
		}
	} else {
		first, _ := f.resolve(dict["FirstChar"]).(float64)
		if widths, ok := f.resolve(dict["Widths"]).([]any); ok {
			for i, item := range widths {
				if width, ok := f.resolve(item).(float64); ok {
					font.widths[int(first)+i] = width
				}
			}
		}
		if descriptor := f.dict(dict["FontDescriptor"]); descriptor != nil {
			if missing, ok := f.resolve(descriptor["MissingWidth"]).(float64); ok && missing > 0 {
				font.fallback = missing
			}
		}
		if base, ok := dict["BaseFont"].(pdfName); ok && len(font.widths) == 0 {
			// The standard fonts carry no widths; Helvetica's are close enough
			// for word spacing.
			bold := strings.Contains(string(base), "Bold")
			for c := 32; c < 256; c++ {
				font.widths[c] = float64(helveticaWidth(winAnsiRune(byte(c)), bold))
			}
		}
		switch encoding := f.resolve(dict["Encoding"]).(type) {
		case pdfName:
			if encoding == "MacRomanEncoding" {
				for i := 128; i < 256; i++ {
					font.simple[i] = macRomanHigh[i-128]
				}
			}
		case pdfDict:
			if differences, ok := f.resolve(encoding["Differences"]).([]any); ok {
				code := 0
				for _, item := range differences {
					switch v := f.resolve(item).(type) {
					case float64:
						code = int(v)
					case pdfName:
						if code >= 0 && code < 256 {
							if r, ok := glyphRune(string(v)); ok {
								font.simple[code] = r
							}
						}
						code++
					}
				}
			}
		}
	}
	if stream, ok := f.resolve(dict["ToUnicode"]).(*pdfStream); ok {
		if data, err := f.decode(stream); err == nil {
			font.toUni = parseCMap(data)
		}
	}
	return font
}

func parseCMap(data []byte) map[int]string {
	out := map[int]string{}
	l := &pdfLexer{data: data}
	var operands []any
	unicode := func(raw []byte) string {
		if len(raw)%2 == 1 {
			return string(raw)
		}
		units := make([]uint16, len(raw)/2)
		for i := range units {
			units[i] = uint16(raw[2*i])<<8 | uint16(raw[2*i+1])
		}
		return string(utf16.Decode(units))
	}
	code := func(raw []byte) int {
		value := 0
		for _, b := range raw[:min(len(raw), 4)] {
			value = value<<8 | int(b)
		}
		return value
	}
	for len(out) < 70000 {
		token, err := l.token()
		if err != nil {
			break
		}
		switch t := token.(type) {
		case pdfKeyword:
			switch t {
			case "[":
				value, err := l.finish(token, 0)
				if err != nil {
					return out
				}
				operands = append(operands, value)
				continue
			case "endbfchar":
				for i := 0; i+1 < len(operands); i += 2 {
					src, ok1 := operands[i].([]byte)
					dst, ok2 := operands[i+1].([]byte)
					if ok1 && ok2 {
						out[code(src)] = unicode(dst)
					}
				}
			case "endbfrange":
				for i := 0; i+2 < len(operands); i += 3 {
					lo, ok1 := operands[i].([]byte)
					hi, ok2 := operands[i+1].([]byte)
					if !ok1 || !ok2 {
						continue
					}
					start, end := code(lo), code(hi)
					if end < start || end-start > 65535 {
						continue
					}
					switch dst := operands[i+2].(type) {
					case []byte:
						base := []rune(unicode(dst))
						if len(base) == 0 {
							continue
						}
						for c := start; c <= end; c++ {
							r := append([]rune{}, base...)
							r[len(r)-1] += rune(c - start)
							out[c] = string(r)
						}
					case []any:
						for j, item := range dst {
							if raw, ok := item.([]byte); ok && start+j <= end {
								out[start+j] = unicode(raw)
							}
						}
					}
				}
			}
			operands = operands[:0]
		default:
			if len(operands) < 3000 {
				operands = append(operands, token)
			}
		}
	}
	return out
}

func (font *pdfFont) codes(raw []byte) []int {
	if !font.twoByte {
		out := make([]int, len(raw))
		for i, b := range raw {
			out[i] = int(b)
		}
		return out
	}
	out := make([]int, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		out = append(out, int(raw[i])<<8|int(raw[i+1]))
	}
	return out
}

func (font *pdfFont) text(c int) string {
	if s, ok := font.toUni[c]; ok {
		return s
	}
	if font.twoByte {
		return ""
	}
	return string(font.simple[c&0xff])
}

func (font *pdfFont) width(c int) float64 {
	if w, ok := font.widths[c]; ok {
		return w
	}
	return font.fallback
}

// ---- Content streams ----

type pdfMatrix [6]float64

var identity = pdfMatrix{1, 0, 0, 1, 0, 0}

func (m pdfMatrix) mul(n pdfMatrix) pdfMatrix {
	return pdfMatrix{
		m[0]*n[0] + m[1]*n[2], m[0]*n[1] + m[1]*n[3],
		m[2]*n[0] + m[3]*n[2], m[2]*n[1] + m[3]*n[3],
		m[4]*n[0] + m[5]*n[2] + n[4], m[4]*n[1] + m[5]*n[3] + n[5],
	}
}

type textRun struct {
	x, y, end, size float64
	text            string
}

func (f *pdfFile) pages() []pdfDict {
	var out []pdfDict
	seen := map[int]bool{}
	var walk func(node any, inherited pdfDict, depth int)
	walk = func(node any, inherited pdfDict, depth int) {
		if ref, ok := node.(pdfRef); ok {
			if seen[ref.num] {
				return
			}
			seen[ref.num] = true
		}
		dict := f.dict(node)
		if dict == nil || depth > 24 || len(out) >= maxPDFPages {
			return
		}
		resources := inherited
		if r := f.dict(dict["Resources"]); r != nil {
			resources = r
		}
		if kids, ok := f.resolve(dict["Kids"]).([]any); ok {
			for _, kid := range kids {
				walk(kid, resources, depth+1)
			}
			return
		}
		if dict["Type"] == pdfName("Page") || dict["Contents"] != nil {
			page := pdfDict{}
			for k, v := range dict {
				page[k] = v
			}
			page["Resources"] = resources
			out = append(out, page)
		}
	}
	if root := f.dict(f.trailer["Root"]); root != nil {
		walk(root["Pages"], nil, 0)
	}
	if len(out) == 0 {
		for num := 0; num < maxPDFObjects && len(out) < maxPDFPages; num++ {
			if dict := f.dict(f.objects[num]); dict != nil && dict["Type"] == pdfName("Page") {
				walk(pdfRef{num}, nil, 0)
			}
		}
	}
	return out
}

func (f *pdfFile) contents(page pdfDict) []byte {
	var parts []any
	switch c := f.resolve(page["Contents"]).(type) {
	case *pdfStream:
		parts = []any{c}
	case []any:
		parts = c
	}
	var out []byte
	for _, part := range parts {
		if stream, ok := f.resolve(part).(*pdfStream); ok {
			if data, err := f.decode(stream); err == nil && len(out)+len(data) <= maxPDFStream {
				out = append(out, data...)
				out = append(out, '\n')
			}
		}
	}
	return out
}

func (f *pdfFile) pageRuns(page pdfDict) []textRun {
	resources := f.dict(page["Resources"])
	fonts := f.dict(resources["Font"])
	cache := map[pdfName]*pdfFont{}
	var runs []textRun
	f.runContent(f.contents(page), fonts, f.dict(resources["XObject"]), cache, identity, &runs, 0)
	return runs
}

func (f *pdfFile) runContent(content []byte, fonts, xobjects pdfDict, cache map[pdfName]*pdfFont, ctm pdfMatrix, runs *[]textRun, depth int) {
	l := &pdfLexer{data: content}
	var operands []any
	var stack []pdfMatrix
	tm, lm := identity, identity
	var font *pdfFont
	var size, leading, charSpace, wordSpace float64
	scale := 1.0
	rise := 0.0
	show := func(raw []byte) {
		if font == nil {
			font = &pdfFont{widths: map[int]float64{}, fallback: 500}
			for i := range font.simple {
				font.simple[i] = winAnsiRune(byte(i))
			}
		}
		start := pdfMatrix{1, 0, 0, 1, 0, rise}.mul(tm).mul(ctm)
		var text strings.Builder
		advance := 0.0
		for _, c := range font.codes(raw) {
			text.WriteString(font.text(c))
			w := font.width(c)/1000*size + charSpace
			if !font.twoByte && c == 32 {
				w += wordSpace
			}
			advance += w * scale
		}
		endM := pdfMatrix{1, 0, 0, 1, advance, rise}.mul(tm).mul(ctm)
		tm = pdfMatrix{1, 0, 0, 1, advance, 0}.mul(tm)
		m := tm.mul(ctm)
		sizeOnPage := size * math.Hypot(m[2], m[3])
		if sizeOnPage == 0 {
			sizeOnPage = size
		}
		if text.Len() > 0 && len(*runs) < 40000 {
			*runs = append(*runs, textRun{x: start[4], y: start[5], end: endM[4], size: math.Abs(sizeOnPage), text: text.String()})
		}
	}
	num := func(i int) float64 {
		if i < len(operands) {
			if v, ok := operands[i].(float64); ok {
				return v
			}
		}
		return 0
	}
	for {
		token, err := l.token()
		if err != nil {
			return
		}
		op, isOp := token.(pdfKeyword)
		if !isOp || op == "[" || op == "<<" {
			value, err := l.finish(token, 0)
			if err != nil {
				return
			}
			if len(operands) < 64 {
				operands = append(operands, value)
			}
			continue
		}
		switch op {
		case "BI":
			// Skip inline image data, which is binary.
			end := bytes.Index(content[l.pos:], []byte("EI"))
			for end >= 0 && l.pos+end+2 < len(content) && !isPDFSpace(content[l.pos+end+2]) {
				next := bytes.Index(content[l.pos+end+2:], []byte("EI"))
				if next < 0 {
					end = -1
					break
				}
				end += 2 + next
			}
			if end < 0 {
				return
			}
			l.pos += end + 2
		case "q":
			if len(stack) < 64 {
				stack = append(stack, ctm)
			}
		case "Q":
			if len(stack) > 0 {
				ctm = stack[len(stack)-1]
				stack = stack[:len(stack)-1]
			}
		case "cm":
			if len(operands) == 6 {
				ctm = pdfMatrix{num(0), num(1), num(2), num(3), num(4), num(5)}.mul(ctm)
			}
		case "BT":
			tm, lm = identity, identity
		case "Tf":
			if len(operands) == 2 {
				name, _ := operands[0].(pdfName)
				if cached, ok := cache[name]; ok {
					font = cached
				} else if len(cache) < 64 {
					font = f.font(fonts[name])
					cache[name] = font
				}
				size = num(1)
			}
		case "Tc":
			charSpace = num(0)
		case "Tw":
			wordSpace = num(0)
		case "Tz":
			scale = num(0) / 100
		case "TL":
			leading = num(0)
		case "Ts":
			rise = num(0)
		case "Td", "TD":
			if op == "TD" {
				leading = -num(1)
			}
			lm = pdfMatrix{1, 0, 0, 1, num(0), num(1)}.mul(lm)
			tm = lm
		case "Tm":
			if len(operands) == 6 {
				lm = pdfMatrix{num(0), num(1), num(2), num(3), num(4), num(5)}
				tm = lm
			}
		case "T*":
			lm = pdfMatrix{1, 0, 0, 1, 0, -leading}.mul(lm)
			tm = lm
		case "Tj":
			if len(operands) > 0 {
				if raw, ok := operands[0].([]byte); ok {
					show(raw)
				}
			}
		case "'", "\"":
			lm = pdfMatrix{1, 0, 0, 1, 0, -leading}.mul(lm)
			tm = lm
			if op == "\"" && len(operands) == 3 {
				wordSpace, charSpace = num(0), num(1)
			}
			if len(operands) > 0 {
				if raw, ok := operands[len(operands)-1].([]byte); ok {
					show(raw)
				}
			}
		case "TJ":
			if len(operands) > 0 {
				if array, ok := operands[0].([]any); ok {
					for _, item := range array {
						switch v := item.(type) {
						case []byte:
							show(v)
						case float64:
							shift := -v / 1000 * size * scale
							// A wide negative kern is how many generators write a space.
							if v < -180 {
								*runs = append(*runs, textRun{text: " ", size: -1})
							}
							tm = pdfMatrix{1, 0, 0, 1, shift, 0}.mul(tm)
						}
					}
				}
			}
		case "Do":
			if depth < 3 && len(operands) == 1 {
				name, _ := operands[0].(pdfName)
				if stream, ok := f.resolve(xobjects[name]).(*pdfStream); ok && stream.dict["Subtype"] == pdfName("Form") {
					if data, err := f.decode(stream); err == nil {
						resources := f.dict(stream.dict["Resources"])
						innerFonts, innerX := fonts, xobjects
						if resources != nil {
							if r := f.dict(resources["Font"]); r != nil {
								innerFonts = r
							}
							if r := f.dict(resources["XObject"]); r != nil {
								innerX = r
							}
						}
						matrix := identity
						if m, ok := f.resolve(stream.dict["Matrix"]).([]any); ok && len(m) == 6 {
							for i := range matrix {
								matrix[i], _ = f.resolve(m[i]).(float64)
							}
						}
						f.runContent(data, innerFonts, innerX, map[pdfName]*pdfFont{}, matrix.mul(ctm), runs, depth+1)
					}
				}
			}
		}
		operands = operands[:0]
	}
}

// joinRuns orders runs into lines and inserts spaces at visible gaps.
func joinRuns(runs []textRun) string {
	var out strings.Builder
	var last *textRun
	pendingSpace := false
	// Generators that draw spaces as glyphs position letters loosely around
	// hyphens and kerned pairs, so only a wide gap separates words there.
	spaces := 0
	for _, run := range runs {
		if strings.Contains(run.text, " ") {
			spaces++
		}
	}
	gapRatio := 0.26
	if spaces > 20 {
		gapRatio = 0.55
	}
	for i := range runs {
		run := &runs[i]
		if run.size < 0 {
			pendingSpace = true
			continue
		}
		if last != nil {
			lineGap := math.Abs(run.y - last.y)
			size := math.Max(1, math.Max(run.size, last.size))
			switch {
			case lineGap > size*0.6:
				out.WriteByte('\n')
			case run.x-last.end > size*4:
				// A wide jump on one line is a column or a right-aligned date,
				// so the reader sees two fields rather than one phrase.
				text := strings.TrimRight(out.String(), " ")
				out.Reset()
				out.WriteString(text + " | ")
				run.text = strings.TrimLeft(run.text, " ")
			case pendingSpace || run.x-last.end > size*gapRatio || run.x < last.x-size:
				if !strings.HasSuffix(out.String(), " ") && !strings.HasPrefix(run.text, " ") {
					out.WriteByte(' ')
				}
			}
		}
		pendingSpace = false
		out.WriteString(run.text)
		last = run
		if out.Len() > maxResumeText*2 {
			break
		}
	}
	return out.String()
}

func extractPDF(data []byte) (string, error) {
	f, err := parsePDF(data)
	if err != nil {
		return "", err
	}
	var pages []string
	for _, page := range f.pages() {
		pages = append(pages, joinRuns(f.pageRuns(page)))
	}
	text := strings.Map(func(r rune) rune {
		if r == ' ' {
			return ' '
		}
		if r == utf8.RuneError || (r < 32 && r != '\n' && r != '\t') {
			return -1
		}
		return r
	}, strings.Join(pages, "\n"))
	lines := strings.Split(text, "\n")
	kept := lines[:0]
	for _, line := range lines {
		if line = strings.Join(strings.Fields(line), " "); line != "" {
			kept = append(kept, line)
		}
	}
	text = strings.Join(kept, "\n")
	if len(strings.Fields(text)) < 8 {
		return "", errPDF
	}
	if len(text) > maxResumeText {
		return "", errors.New("The résumé is too long. Paste the relevant sections as text.")
	}
	return text, nil
}

// ---- Encodings ----

var winAnsiHigh = [32]rune{
	'€', 0, '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', 0, 'Ž', 0,
	0, '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', 0, 'ž', 'Ÿ',
}

func winAnsiRune(b byte) rune {
	if b >= 0x80 && b < 0xa0 {
		if r := winAnsiHigh[b-0x80]; r != 0 {
			return r
		}
		return ' '
	}
	return rune(b)
}

func winAnsiByte(r rune) (byte, bool) {
	if r < 0x80 || (r >= 0xa0 && r <= 0xff) {
		return byte(r), true
	}
	for i, candidate := range winAnsiHigh {
		if candidate == r && r != 0 {
			return byte(0x80 + i), true
		}
	}
	return 0, false
}

var macRomanHigh = []rune("ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ")

var glyphNames = map[string]rune{
	"space": ' ', "bullet": '•', "endash": '–', "emdash": '—', "quoteleft": '‘', "quoteright": '’',
	"quotedblleft": '“', "quotedblright": '”', "quotesingle": '\'', "ellipsis": '…', "fi": 'ﬁ', "fl": 'ﬂ',
	"hyphen": '-', "period": '.', "comma": ',', "colon": ':', "semicolon": ';', "slash": '/', "bar": '|',
	"at": '@', "ampersand": '&', "parenleft": '(', "parenright": ')', "plus": '+', "numbersign": '#',
	"zero": '0', "one": '1', "two": '2', "three": '3', "four": '4', "five": '5', "six": '6', "seven": '7', "eight": '8', "nine": '9',
}

func glyphRune(name string) (rune, bool) {
	if r, ok := glyphNames[name]; ok {
		return r, true
	}
	if len(name) == 1 {
		return rune(name[0]), true
	}
	if strings.HasPrefix(name, "uni") && len(name) == 7 {
		if value, err := strconv.ParseUint(name[3:], 16, 32); err == nil {
			return rune(value), true
		}
	}
	return 0, false
}
