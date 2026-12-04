package main

import (
	"fmt"
	"strings"
	"testing"
)

// Synthetic files laid out like LinkedIn's "Download your data" export.
const linkedInPositions = "Company Name,Title,Description,Location,Started On,Finished On\r\n" +
	"Northwind Analytics,Senior Data Engineer,\"Led the move from nightly batches to streaming.\r\n- Cut report latency from 6 hours to 4 minutes\r\n- Mentored 3 engineers; ran the \"\"data clinic\"\" office hours\",\"Toronto, Ontario, Canada\",Mar 2022,\r\n" +
	"Contoso Ltd.,Data Engineer,Built ingestion for 40+ partner feeds.,Remote,Jun 2019,Feb 2022\r\n" +
	"Café Bleu,Barista ☕,,Montréal,Sep 2016,May 2019\r\n"

func TestLinkedInExportShapes(t *testing.T) {
	cases := []struct {
		name, file, contents string
		want                 int
		check                func([]Evidence) string
	}{
		{"positions as exported", "Positions.csv", string(rune(0xFEFF)) + linkedInPositions, 3, func(items []Evidence) string {
			current := items[0]
			if current.Title != "Senior Data Engineer" || current.Organization != "Northwind Analytics" {
				return fmt.Sprintf("first role: %+v", current)
			}
			if current.Dates != "Mar 2022 – Present" {
				return "current role dates: " + current.Dates
			}
			if !strings.Contains(current.Detail, `"data clinic"`) || !strings.Contains(current.Detail, "4 minutes") {
				return "description: " + current.Detail
			}
			if items[1].Dates != "Jun 2019 – Feb 2022" || items[2].Title != "Barista ☕" {
				return fmt.Sprintf("other roles: %+v", items[1:])
			}
			return ""
		}},
		{"browser renamed duplicate download", "Positions (1).csv", linkedInPositions, 3, nil},
		{"notes preamble before the header", "Positions.csv", "Notes:\r\n\"This file was exported from LinkedIn.\"\r\n\r\n" + linkedInPositions, 3, nil},
		{"row missing a trailing column", "Positions.csv", "Company Name,Title,Description,Location,Started On,Finished On\nAcme,Engineer,Built things,Remote,Jan 2020\n", 1, nil},
		{"education", "Education.csv", "School Name,Start Date,End Date,Notes,Degree Name,Activities\nUniversity of Waterloo,2015,2020,\"Dean's list\",Bachelor of Applied Science - BASc,Robotics club\n", 1, func(items []Evidence) string {
			if items[0].Title != "Bachelor of Applied Science - BASc" || items[0].Organization != "University of Waterloo" || items[0].Dates != "2015 – 2020" {
				return fmt.Sprintf("%+v", items[0])
			}
			return ""
		}},
		{"certifications", "Certifications.csv", "Name,Url,Authority,Started On,Finished On,License Number\nAWS Certified Data Engineer,https://example.test/c,Amazon Web Services (AWS),Apr 2024,Apr 2027,ABC123\n", 1, nil},
		{"projects", "Projects.csv", "Title,Description,Url,Started On,Finished On\nTransit delay map,Live map of delays,https://example.test/p,Jan 2021,Mar 2021\n", 1, nil},
	}
	for _, c := range cases {
		items, err := importLinkedIn(c.file, c.contents)
		switch {
		case err != nil:
			t.Errorf("%s: %v", c.name, err)
		case len(items) != c.want:
			t.Errorf("%s: read %d entries, want %d: %+v", c.name, len(items), c.want, items)
		case c.check != nil:
			if problem := c.check(items); problem != "" {
				t.Errorf("%s: %s", c.name, problem)
			}
		}
	}
}
