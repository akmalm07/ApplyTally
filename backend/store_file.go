package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
)

// fileStore is the self-hosted store: the memory store, made durable in a
// data directory. Every transaction is appended to journal.jsonl and synced
// before it is applied, so an acknowledged write survives a crash. On start
// the snapshot is loaded, the journal replayed and a new snapshot written.
// One process owns the directory: run a single API container per volume.
type fileStore struct {
	*memoryStore
	dir     string
	journal *os.File
	size    int64
}

// compactAt is the journal size that triggers a new snapshot.
const compactAt = 32 << 20

// journalEntry holds one transaction's writes; a null document is a delete.
type journalEntry map[string]map[string]json.RawMessage

func newFileStore(dir string) (*fileStore, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &fileStore{memoryStore: newMemoryStore(), dir: dir}
	if err := s.load(); err != nil {
		return nil, err
	}
	if err := s.snapshot(); err != nil {
		return nil, err
	}
	s.memoryStore.persist = s.append
	return s, nil
}

func (s *fileStore) load() error {
	snapshot, err := os.ReadFile(filepath.Join(s.dir, "snapshot.json"))
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		return err
	default:
		var data map[string]map[string]json.RawMessage
		if err := json.Unmarshal(snapshot, &data); err != nil {
			return fmt.Errorf("store: snapshot is damaged: %w", err)
		}
		s.memoryStore.apply(decodeWrites(data))
	}
	journal, err := os.Open(filepath.Join(s.dir, "journal.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer journal.Close()
	reader := bufio.NewReaderSize(journal, 1<<20)
	replayed := 0
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			var entry journalEntry
			if json.Unmarshal(line, &entry) != nil {
				return fmt.Errorf("store: journal entry %d is damaged", replayed+1)
			}
			s.memoryStore.apply(decodeWrites(entry))
			replayed++
		}
		// A final line without a newline is a write that never finished
		// syncing, so it was never acknowledged and is dropped.
		if err != nil {
			break
		}
	}
	if replayed > 0 {
		log.Printf("store: replayed %d journal entries", replayed)
	}
	return nil
}

func decodeWrites(entry map[string]map[string]json.RawMessage) map[string]map[string][]byte {
	writes := map[string]map[string][]byte{}
	for collection, docs := range entry {
		writes[collection] = map[string][]byte{}
		for id, doc := range docs {
			if bytes.Equal(doc, []byte("null")) {
				writes[collection][id] = nil
			} else {
				writes[collection][id] = doc
			}
		}
	}
	return writes
}

// append runs under the memory store's lock, before the writes are applied.
func (s *fileStore) append(writes map[string]map[string][]byte) error {
	entry := journalEntry{}
	for collection, docs := range writes {
		entry[collection] = map[string]json.RawMessage{}
		for id, doc := range docs {
			if doc == nil {
				entry[collection][id] = json.RawMessage("null")
			} else {
				entry[collection][id] = doc
			}
		}
	}
	line, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	if _, err := s.journal.Write(line); err != nil {
		return err
	}
	if err := s.journal.Sync(); err != nil {
		return err
	}
	s.size += int64(len(line))
	if s.size >= compactAt {
		// Compaction includes these writes, so apply them first; the memory
		// store applying them again afterwards is harmless.
		s.memoryStore.apply(writes)
		if err := s.snapshot(); err != nil {
			log.Printf("store: compaction failed, journal kept: %v", err)
		}
	}
	return nil
}

// snapshot writes all data to snapshot.json atomically and starts an empty
// journal. Callers hold the lock or run before the store is shared.
func (s *fileStore) snapshot() error {
	data := map[string]map[string]json.RawMessage{}
	for collection, docs := range s.memoryStore.data {
		data[collection] = map[string]json.RawMessage{}
		for id, doc := range docs {
			data[collection][id] = doc
		}
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if err := writeFileSynced(filepath.Join(s.dir, "snapshot.json"), encoded); err != nil {
		return err
	}
	if s.journal != nil {
		s.journal.Close()
	}
	journal, err := os.OpenFile(filepath.Join(s.dir, "journal.jsonl"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	s.journal, s.size = journal, 0
	return syncDir(s.dir)
}

func (s *fileStore) Close() error {
	s.memoryStore.mu.Lock()
	defer s.memoryStore.mu.Unlock()
	return s.journal.Close()
}

func writeFileSynced(path string, data []byte) error {
	temporary := path + ".tmp"
	file, err := os.OpenFile(temporary, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		return err
	}
	return syncDir(filepath.Dir(path))
}

func syncDir(dir string) error {
	handle, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer handle.Close()
	// Some filesystems do not support syncing a directory; the rename has
	// still happened.
	_ = handle.Sync()
	return nil
}
