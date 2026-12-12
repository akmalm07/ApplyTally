import { useLayoutEffect, useRef, useState } from "react";
import type { Evidence } from "./contracts.js";
import {
  classYears,
  readEducation,
  writeEducation,
  type EducationFields,
} from "./education.js";
import { useActivity } from "./ui.js";

const encoder = new TextEncoder();

/**
 * The profile's Education section: each school with its own fields, so the
 * graduation date, class year, GPA, coursework and honors are stated rather
 * than buried in free text.
 */
export function EducationSection({
  entries,
  save,
  remove,
}: {
  entries: Evidence[];
  save: (entry: Evidence) => void;
  remove: (id: string) => void;
}) {
  const [editing, setEditing] = useState<{
    item?: Evidence;
    level: EducationFields["level"];
    opener: HTMLElement;
    id: number;
  }>();
  const editorID = useRef(0);
  const open = (
    level: EducationFields["level"],
    opener: HTMLElement,
    item?: Evidence,
  ) => {
    editorID.current += 1;
    setEditing({ item, level, opener, id: editorID.current });
  };
  return (
    <section className="section" aria-labelledby="education-heading">
      <h2 id="education-heading">Education</h2>
      <p className="fine">
        Your school, when you graduate or expect to, your year, GPA, relevant
        courses and honors. ApplyTally uses them to check graduation and GPA
        requirements and prints them on your résumé.
      </p>
      <ul id="education-list" className="entries">
        {entries.map((item) => {
          const fields = readEducation(item);
          return (
            <li key={item.id} className="row between">
              <div>
                <strong>{fields.school || fields.degree}</strong>
                <p className="fine">
                  {[
                    fields.school ? fields.degree : "",
                    item.dates,
                    fields.year,
                    fields.gpa && `GPA ${fields.gpa}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="quiet"
                  aria-label={`Edit ${fields.school || fields.degree}`}
                  onClick={(event) =>
                    open(fields.level, event.currentTarget, item)
                  }
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={`Remove ${fields.school || fields.degree}`}
                  onClick={() => {
                    remove(item.id);
                    setEditing(undefined);
                  }}
                >
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {editing ? (
        <EducationEditor
          key={editing.id}
          item={editing.item}
          level={editing.level}
          cancel={() => {
            setEditing(undefined);
            editing.opener.focus();
          }}
          save={(entry) => {
            save(entry);
            setEditing(undefined);
            editing.opener.focus();
          }}
        />
      ) : (
        <div className="actions manual-actions">
          <button
            type="button"
            id="add-college"
            className="secondary compact"
            onClick={(event) => open("college", event.currentTarget)}
          >
            Add college
          </button>
          <button
            type="button"
            id="add-high-school"
            className="quiet"
            onClick={(event) => open("high school", event.currentTarget)}
          >
            Add high school
          </button>
        </div>
      )}
    </section>
  );
}

function EducationEditor({
  item,
  level,
  save,
  cancel,
}: {
  item?: Evidence;
  level: EducationFields["level"];
  save: (entry: Evidence) => void;
  cancel: () => void;
}) {
  const { status } = useActivity();
  const [fields, setFields] = useState<EducationFields>(() =>
    item
      ? readEducation(item)
      : {
          level,
          school: "",
          degree: "",
          location: "",
          graduation: "",
          expected: true,
          year: "",
          gpa: "",
          coursework: "",
          honors: "",
          notes: "",
        },
  );
  const school = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => school.current?.focus(), []);
  const set =
    <K extends keyof EducationFields>(key: K) =>
    (value: EducationFields[K]) =>
      setFields((current) => ({ ...current, [key]: value }));
  const text = (key: keyof EducationFields) => ({
    value: fields[key] as string,
    onChange: (
      event: React.ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) => set(key)(event.currentTarget.value as never),
  });
  const college = fields.level === "college";

  function commit() {
    if (!fields.school.trim()) {
      status("Enter the name of your school.", true);
      return;
    }
    if (
      fields.graduation.trim() &&
      !/\b(19|20)\d\d\b/.test(fields.graduation)
    ) {
      status(
        "Write the graduation date as a month and year, such as Jun 2029.",
        true,
      );
      return;
    }
    const entry = writeEducation(fields, item);
    if (
      encoder.encode(entry.title).length > 250 ||
      encoder.encode(entry.organization).length > 250 ||
      encoder.encode(entry.dates).length > 180 ||
      encoder.encode(entry.detail).length > 2000
    ) {
      status("This entry is too long. Shorten the coursework or honors.", true);
      return;
    }
    status();
    save(entry);
  }

  return (
    <div className="editor fields" id="education-editor">
      <label>
        Level
        <select
          value={fields.level}
          onChange={(event) =>
            set("level")(event.currentTarget.value as EducationFields["level"])
          }
        >
          <option value="college">College or university</option>
          <option value="high school">High school</option>
        </select>
      </label>
      <label>
        School
        <input ref={school} maxLength={170} {...text("school")} />
      </label>
      {college && (
        <label>
          Degree and major
          <input
            maxLength={170}
            placeholder="B.S. in Computer Science"
            {...text("degree")}
          />
        </label>
      )}
      <label>
        City
        <input
          maxLength={90}
          placeholder="Brooklyn, NY"
          {...text("location")}
        />
      </label>
      <label>
        {fields.expected ? "Expected graduation" : "Graduation date"}
        <input maxLength={40} placeholder="Jun 2029" {...text("graduation")} />
      </label>
      <label className="keep-files">
        <input
          type="checkbox"
          checked={fields.expected}
          onChange={(event) => set("expected")(event.currentTarget.checked)}
        />
        I’m still studying here
      </label>
      {college && fields.expected && (
        <label>
          Current year
          <select {...text("year")}>
            <option value="">Not stated</option>
            {classYears.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        GPA
        <input maxLength={30} placeholder="3.7/4.0" {...text("gpa")} />
      </label>
      {college && (
        <label>
          Relevant coursework
          <textarea
            maxLength={600}
            placeholder="Data Structures, Discrete Mathematics, Databases"
            {...text("coursework")}
          />
        </label>
      )}
      <label>
        Honors and awards
        <textarea
          maxLength={600}
          placeholder={"One per line, such as Dean’s List (Fall 2025)"}
          {...text("honors")}
        />
      </label>
      <div className="row">
        <button type="button" className="secondary" onClick={commit}>
          {item ? "Update school" : "Add school"}
        </button>
        <button type="button" className="quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
