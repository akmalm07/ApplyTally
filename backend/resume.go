package main

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"strings"
	"unicode"
)

type resumeSection struct {
	kind, title string
}

var resumeSections = []resumeSection{
	{"experience", "Experience"}, {"project", "Projects"}, {"education", "Education"},
	{"skill", "Skills"}, {"certification", "Certifications"},
}

// docxWriter collects paragraphs for a single-section Word document.
type docxWriter struct{ doc strings.Builder }

func (d *docxWriter) paragraph(text, style string) {
	if text == "" {
		return
	}
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\t' && r != '\n' && r != '\r' {
			return -1
		}
		return r
	}, text)
	d.doc.WriteString(`<w:p><w:pPr><w:pStyle w:val="` + style + `"/></w:pPr><w:r><w:t xml:space="preserve">`)
	_ = xml.EscapeText(&d.doc, []byte(text))
	d.doc.WriteString(`</w:t></w:r></w:p>`)
}

func (d *docxWriter) contactHeader(contact Contact) {
	d.paragraph(contact.Name, "Title")
	d.paragraph(joinNonempty(" · ", contact.Email, contact.Phone, contact.Location), "Normal")
	d.paragraph(joinNonempty(" · ", contact.LinkedIn, contact.GitHub, contact.Website), "Normal")
}

func (d *docxWriter) bytes() ([]byte, error) {
	body := xml.Header + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` + d.doc.String() +
		`<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="860" w:right="1040" w:bottom="860" w:left="1040" w:header="400" w:footer="400" w:gutter="0"/></w:sectPr></w:body></w:document>`
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, file := range []struct{ name, content string }{
		{"[Content_Types].xml", contentTypes}, {"_rels/.rels", packageRelationships},
		{"word/document.xml", body}, {"word/_rels/document.xml.rels", docRelationships}, {"word/styles.xml", docStyles},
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

func buildResume(contact Contact, evidence []Evidence) ([]byte, error) {
	var d docxWriter
	d.contactHeader(contact)
	for _, section := range resumeSections {
		started := false
		for _, entry := range evidence {
			if entry.Kind != section.kind {
				continue
			}
			if !started {
				d.paragraph(section.title, "Heading1")
				started = true
			}
			d.paragraph(joinNonempty(" · ", entry.Title, entry.Organization), "Entry")
			d.paragraph(entry.Dates, "Normal")
			for _, line := range strings.Split(entry.Detail, "\n") {
				d.paragraph(strings.TrimSpace(line), "Normal")
			}
			d.paragraph(entry.URL, "Normal")
		}
	}
	return d.bytes()
}

func joinNonempty(sep string, values ...string) string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			out = append(out, value)
		}
	}
	return strings.Join(out, sep)
}

const contentTypes = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`
const packageRelationships = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
const docRelationships = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
const docStyles = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="65" w:line="275" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:after="160"/></w:pPr><w:rPr><w:b/><w:sz w:val="43"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="235" w:after="75"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Entry"><w:name w:val="Entry"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="105" w:after="65"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Letter"><w:name w:val="Letter"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="180"/></w:pPr></w:style></w:styles>`
