package main

import (
	"context"
	"encoding/csv"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
)

var gitHubName = regexp.MustCompile("^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")
var repoName = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,100}$")
var errGitHubInput = errors.New("Enter a valid GitHub username.")

type gitHubImporter struct {
	base   string
	client *http.Client
}

func (g gitHubImporter) repos(ctx context.Context, handle string) ([]Evidence, error) {
	if !gitHubName.MatchString(handle) || strings.Contains(handle, "--") {
		return nil, errGitHubInput
	}
	var repos []struct {
		Name, Description, Language, Visibility string
		Topics                                  []string
		Fork, Archived, Private                 bool
	}
	err := requestJSON(ctx, g.client, http.MethodGet, g.base+"/users/"+handle+"/repos?sort=pushed&per_page=50", "", nil, &repos)
	if err != nil {
		return nil, errors.New("GitHub import failed. Check the username and try again later.")
	}
	items := []Evidence{}
	names := map[string]bool{}
	for _, repo := range repos {
		if repo.Fork || repo.Archived || repo.Private || (repo.Visibility != "" && repo.Visibility != "public") ||
			!repoName.MatchString(repo.Name) || repo.Name == "." || repo.Name == ".." || names[repo.Name] {
			continue
		}
		names[repo.Name] = true
		detail := []string{repo.Description}
		if repo.Language != "" {
			detail = append(detail, "Language: "+repo.Language)
		}
		if len(repo.Topics) > 0 {
			detail = append(detail, "Topics: "+strings.Join(repo.Topics, ", "))
		}
		items = append(items, Evidence{
			ID:   stableID("project", "github", strings.ToLower(handle), repo.Name),
			Kind: "project", Source: "github", Title: repo.Name,
			Detail: clip(strings.Join(detail, "\n"), 2000), URL: "https://github.com/" + handle + "/" + repo.Name,
		})
		if len(items) == 24 {
			break
		}
	}
	return items, nil
}

type linkedInColumns struct {
	kind                            string
	title, org, start, end, details []string
}

var linkedInFiles = map[string]linkedInColumns{
	"positions.csv":      {"experience", []string{"title"}, []string{"company name"}, []string{"started on", "start date"}, []string{"finished on", "end date"}, []string{"description"}},
	"education.csv":      {"education", []string{"degree name", "degree", "school name"}, []string{"school name"}, []string{"start date", "started on"}, []string{"end date", "finished on"}, []string{"field of study", "notes", "activities"}},
	"projects.csv":       {"project", []string{"title", "project name", "name"}, nil, []string{"started on", "start date"}, []string{"finished on", "end date"}, []string{"description"}},
	"certifications.csv": {"certification", []string{"name", "title"}, []string{"authority", "issuing organization"}, []string{"started on", "start date", "issued on"}, []string{"finished on", "end date"}, nil},
}

// linkedInName accepts the export's file names as browsers save them,
// including "Positions (1).csv" for a second download.
var linkedInName = regexp.MustCompile(`^(positions|education|projects|certifications)(?:\s*\(\d+\)|[_-]\d+)?\.csv$`)

func importLinkedIn(filename, contents string) ([]Evidence, error) {
	name := strings.ToLower(strings.TrimSpace(filename[strings.LastIndexAny(filename, `/\`)+1:]))
	var columns linkedInColumns
	ok := false
	if match := linkedInName.FindStringSubmatch(name); match != nil {
		columns, ok = linkedInFiles[match[1]+".csv"]
	}
	if !ok || contents == "" || len(contents) > 240000 {
		return nil, errors.New("Choose a LinkedIn Positions, Education, Projects or Certifications CSV under 240 KB.")
	}
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(contents, "\ufeff")))
	// Rows may be short when LinkedIn leaves trailing columns out.
	reader.FieldsPerRecord = -1
	// Some exports start with a few lines of notes; the header is the first
	// row naming the expected title column.
	headers := map[string]int{}
	for attempt := 0; attempt < 8 && len(headers) == 0; attempt++ {
		header, err := reader.Read()
		if err != nil {
			return nil, errors.New("This CSV does not match the selected LinkedIn export type.")
		}
		names := map[string]int{}
		for i, column := range header {
			names[strings.ToLower(strings.TrimSpace(strings.TrimPrefix(column, "\ufeff")))] = i
		}
		for _, alias := range columns.title {
			if _, ok := names[alias]; ok {
				headers = names
			}
		}
	}
	if len(headers) == 0 {
		return nil, errors.New("This CSV does not match the selected LinkedIn export type.")
	}
	out := []Evidence{}
	seen := map[string]bool{}
	for {
		row, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("The LinkedIn CSV contains an invalid row.")
		}
		find := func(keys []string) string {
			for _, key := range keys {
				if column, ok := headers[key]; ok && column < len(row) && strings.TrimSpace(row[column]) != "" {
					return row[column]
				}
			}
			return ""
		}
		title := clip(find(columns.title), 250)
		if title == "" {
			continue
		}
		org := clip(find(columns.org), 250)
		start := clip(find(columns.start), 80)
		end := clip(find(columns.end), 80)
		shownEnd := end
		// A position with a start and no end is the current one.
		if columns.kind == "experience" && start != "" && end == "" {
			shownEnd = "Present"
		}
		dates := strings.Trim(strings.Join([]string{start, shownEnd}, " – "), " –")
		id := stableID(columns.kind, "linkedin", title, org, start, end)
		if seen[id] {
			continue
		}
		seen[id] = true
		var details []string
		for _, key := range columns.details {
			if detail := find([]string{key}); detail != "" {
				details = append(details, detail)
			}
		}
		out = append(out, Evidence{
			ID: id, Kind: columns.kind, Source: "linkedin", Title: title,
			Organization: org, Dates: dates, Detail: clip(strings.Join(details, "\n"), 2000),
		})
		if len(out) == maxEvidence {
			break
		}
	}
	return out, nil
}
