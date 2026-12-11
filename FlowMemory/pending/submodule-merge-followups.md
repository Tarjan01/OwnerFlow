# Submodule merge follow-ups

This note tracks confirmed follow-ups from the Gitlink merge repair review. The Godot MCP approval question is tracked separately and is outside this note.

## Failed acquisition residue

A failed submodule acquisition can leave unreferenced objects in the target object database or an empty/orphan module GitDir. The reviewed rollback removes attempt-created pins and checkout paths, and the residue did not affect Owner state, target checkout recovery, or cleanup safety in the reproductions. The follow-up is to assess whether resources created by the failed operation can be safely removed. Avoid pruning shared object databases without proving the objects are exclusively owned by that operation.

## Reviewed .gitmodules URL regression

For an initialized target module whose configured origin is stale, fetching uses the URL from the reviewed Owner commit's .gitmodules through a command-scoped override. The target module config is not rewritten. This behavior passed an isolated reproduction, but no committed regression test covers the stale-origin/new-reviewed-URL case. Add a focused test for that case.