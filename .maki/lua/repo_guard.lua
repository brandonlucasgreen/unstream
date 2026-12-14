-- Repo guard for Unstream.
--
-- Maki loads this only in a trusted checkout. It enforces the rules that need
-- context: commit/push approval, immutable historical migrations, generated
-- files, secret-bearing files, and `npm run verify` before a turn ends.
--
-- The absolute no-gos (force push, hard reset, deploy, migration apply) are in
-- .maki/permissions.toml and cannot be overridden by a permission prompt.

local EDIT_TOOLS = {
  write = true,
  edit = true,
  multiedit = true,
  edit_lines = true,
}

local EDIT_TOOL_NAMES = { "write", "edit", "multiedit", "edit_lines" }

local dirty = false
local verified = false
local verifying = false

local function repo_root()
  return maki.fs.root(maki.uv.cwd(), ".git") or maki.uv.cwd()
end

local function normalized(path)
  if not path then
    return nil
  end
  return maki.fs.normalize(path)
end

local function under(path, dir)
  path = normalized(path)
  dir = normalized(dir)
  if not path or not dir then
    return false
  end
  return path == dir or path:sub(1, #dir + 1) == dir .. "/"
end

local function is_secret(path)
  local name = (maki.fs.basename(path or "") or ""):lower()
  if name == ".env" or name == ".envrc" or name:match("^%.env%.") then
    return not (name:match("%.example$") or name:match("%.sample$") or name:match("%.template$"))
  end
  return name == "id_rsa"
    or name == "id_ed25519"
    or name:match("%.pem$")
    or name:match("%.key$")
end

-- Returns true when `pat` starts a command at the beginning or after a
-- separator. The bash tool's own parser handles the authoritative splitting;
-- this is a friendly guard in front of the permission prompt.
local function has_command(command, pat)
  return command:match("^%s*" .. pat) ~= nil
    or command:match("[;&|]%s*" .. pat) ~= nil
end

local function is_force_push(command)
  return command:find("git%s+push") ~= nil
    and (command:find("--force", 1, true) ~= nil or command:match("push%s+%-f") ~= nil)
end

local function staged_secret()
  local id, err = maki.fn.jobstart(
    { "git", "diff", "--cached", "--name-only" },
    { cwd = repo_root(), tail = 200, scope = "plugin" }
  )
  if not id then
    return nil, err
  end
  local out, wait_err = maki.fn.jobwait(id, 5000)
  if not out then
    maki.fn.jobstop(id)
    return nil, wait_err
  end
  if out.exit_code ~= 0 then
    return nil, nil
  end
  for line in (out.stdout or ""):gmatch("[^\n]+") do
    if is_secret(line) then
      return line, nil
    end
  end
  return nil, nil
end

local function run_verify()
  local id, err = maki.fn.jobstart(
    "npm run verify",
    { cwd = repo_root(), tail = 120, scope = "plugin" }
  )
  if not id then
    return nil, err
  end
  local out, wait_err = maki.fn.jobwait(id, 150000)
  if not out then
    maki.fn.jobstop(id)
    return nil, wait_err
  end
  return out, nil
end

local function guard_write(prev, input, ctx)
  local path = input.path
  if not path then
    return prev(input, ctx)
  end

  local full = normalized(path)
  local root = repo_root()

  if under(full, root .. "/supabase/migrations") then
    local meta = maki.fs.metadata(full)
    if meta and meta.is_file then
      return nil, "Historical migrations are immutable. Add a new migration file under supabase/migrations/ instead of editing " .. path .. "."
    end
  end

  if under(full, root) and maki.fs.basename(full) == "deno.lock" then
    return nil, "deno.lock is rewritten by `npm run dev`. Do not edit it; restore it with `git checkout -- deno.lock` before committing."
  end

  if is_secret(full) then
    return nil, "Refusing to write a secret-bearing file (" .. maki.fs.basename(full) .. "). Document keys in .env.example instead."
  end

  return prev(input, ctx)
end

maki.api.set_slot("tool.bash.input", function(prev, input, ctx)
  local command = input.command or ""

  if is_force_push(command) then
    return nil, "Force pushing is never allowed in this repo. Open or update a pull request instead."
  end

  if has_command(command, "git%s+commit") then
    local secret, err = staged_secret()
    if secret then
      return nil, "Refusing to commit: " .. secret .. " looks secret-bearing. Unstage it and document the key in .env.example."
    end
    if err then
      maki.log.warn("repo_guard could not inspect staged files: " .. err)
    end
    if dirty and not verified then
      return nil, { ask = "Edits have not passed `npm run verify`. Run it before committing." }
    end
    return nil, { ask = "Commits need explicit approval in this repo." }
  end

  if has_command(command, "git%s+push")
    or has_command(command, "gh%s+pr%s+create")
    or has_command(command, "gh%s+pr%s+merge") then
    return nil, { ask = "Pushing or opening/merging a PR needs explicit approval in this repo." }
  end

  return prev(input, ctx)
end)

for _, name in ipairs(EDIT_TOOL_NAMES) do
  maki.api.set_slot("tool." .. name .. ".input", guard_write)
end

maki.api.create_autocmd("ToolDone", {
  callback = function(ev)
    local tool = ev.data.tool
    if not tool then
      return
    end

    if EDIT_TOOLS[tool] and not ev.data.is_error then
      dirty = true
      verified = false
      return
    end

    if tool == "bash" and not ev.data.is_error then
      local input = ev.data.input
      local command = input and input.command or ""
      if command:match("npm%s+run%s+verify") then
        dirty = false
        verified = true
      end
    end
  end,
})

maki.api.set_slot("agent.stop", function(prev, stop, ctx)
  if stop.reason == "finished" and dirty and not verified and not verifying then
    verifying = true
    local out, err = run_verify()
    verifying = false

    if not out then
      stop.continue = (stop.continue and stop.continue .. "\n" or "")
        .. "`npm run verify` did not finish (" .. tostring(err) .. "). Run it before finishing."
    elseif out.exit_code ~= 0 then
      local text = (out.stdout or "") .. "\n" .. (out.stderr or "")
      text = text:sub(math.max(1, #text - 3000))
      stop.continue = (stop.continue and stop.continue .. "\n" or "")
        .. "`npm run verify` failed. Fix these before finishing:\n" .. text
    else
      dirty = false
      verified = true
    end
  end

  return prev(stop, ctx)
end)

maki.log.info("repo_guard loaded")
