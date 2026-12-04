#!/usr/bin/env python3
"""kh: envie e baixe arquivos dos seus repositórios do Kiyora Hub pelo terminal.

Começando (igual ao GitHub):
  curl -fsSL https://kiyora-hub.pages.dev/install.sh | sh    instala o comando kh (uma vez)
  kh login            abre o navegador: confira o código e toque em Autorizar
  kh clone MEU-REPO   baixa o repositório e já liga a pasta
  cd MEU-REPO         (edite os arquivos)
  kh push -m "o que mudou"

O kh envia arquivos de texto e também imagens, PDF, zip, áudio, vídeo curto etc. (até 10 MB cada,
50 MB no total por conta). Não envia executáveis do Windows (.exe, .dll, .msi...).

Fluxo mais fácil: entre na pasta do projeto, ligue ela a um repositório e envie:
  cd minha-pasta
  kh link meu-repo
  kh push

Uso:
  kh install                        instala o comando "kh" (Termux: $PREFIX/bin; outros: ~/.local/bin)
  kh login                          entra pelo navegador, sem copiar token (mostra um código para você autorizar)
  kh login TOKEN                    entra com um token manual (também aceita por entrada padrão: << EOF ... EOF)
  kh clone REPO [PASTA]             baixa o repositório para uma pasta nova e liga a pasta a ele
  kh status                         diz se o servidor do Kiyora Hub está pronto
  kh link REPO                      liga a pasta atual a um repositório (a ligação fica na sua configuração, não na pasta)
  kh unlink                         desliga a pasta atual
  kh whoami               mostra a conta conectada
  kh repos                lista seus repositórios
  kh new NOME [descrição] cria um repositório
  kh ls REPO              lista os arquivos do repositório
  kh push REPO [PASTA]    envia os arquivos da pasta: texto, imagens, PDF, zip... (padrão: pasta atual)
        --dry        só mostra o que seria enviado
        -m "texto"   mensagem do commit (padrão: automática)
  kh pull REPO [PASTA]    baixa o repositório (use -f para sobrescrever)
  kh rm REPO ARQUIVO      apaga um arquivo do repositório (aceita -m "texto")
  kh history REPO         mostra os últimos commits do repositório
  kh log                  mostra quem usou sua conta pelo terminal (últimos registros)
  kh doctor               testa se tudo funciona (inclusive nomes com espaço)
  kh chave [ARQUIVO.json] (só para o administrador) procura e confere a chave da conta de serviço baixada do Google
        --servir  mostra o JSON numa página só no seu celular, para selecionar tudo e copiar
        --copiar  copia o JSON direto (precisa do app Termux:API)

Com a pasta ligada (kh link), o nome do repositório pode ser omitido:
  kh push   |   kh push -m "texto"   |   kh pull   |   kh ls   |   kh history
  kh logout               remove o token salvo
"""
import fnmatch, getpass, json, os, pathlib, re, stat, sys, time, urllib.error, urllib.request

URL = os.environ.get("KH_URL", "https://kiyora-hub.pages.dev").rstrip("/")
CFG = pathlib.Path(os.environ.get("KH_CONFIG", str(pathlib.Path.home() / ".kiyora.json")))
UA = "kh-cli/1.7"
MAX_CHARS, BATCH_FILES, BATCH_CHARS = 200000, 25, 1500000
BIN_MAX = 10 * 1024 * 1024                       # arquivos que não são texto: até 10 MB cada
BIN_BLOCK = re.compile(r"\.(exe|msi|scr|dll|apk|com|vbs|bat|cmd)$", re.I)
RE_PATH = re.compile(r"^[A-Za-z0-9._ -]+(/[A-Za-z0-9._ -]+){0,5}$")
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".idea", ".vscode", ".gradle", "dist", "build"}
SKIP_FILES = [".env", ".env.*", "*.pem", "*.key", "*.p12", "id_rsa*", ".kiyora.json", ".kiyora-repo", "kh.py", ".DS_Store", "*.pyc", "*.log"]
ERR = {
    "token_invalido": "Token inválido ou revogado. Gere outro no site e rode: kh login",
    "conta_suspensa": "Sua conta está suspensa.",
    "manutencao": "O Kiyora Hub está em manutenção. Tente mais tarde.",
    "repo_nao_encontrado": "Repositório não encontrado (confira o nome com: kh repos).",
    "nome_invalido": "Nome inválido. Use letras, números, ponto, hífen e sublinhado (até 60).",
    "repo_existe": "Você já tem um repositório com esse nome.",
    "limite_repos": "Limite de repositórios atingido.",
    "arquivo_nao_encontrado": "Arquivo não encontrado nesse repositório.",
    "servidor_nao_configurado": "O servidor do Kiyora Hub ainda não tem o segredo FIREBASE_SA (Cloudflare Pages > Settings > Variables and Secrets, em Production) ou falta um novo deploy depois de criá-lo. Se você não é o administrador do site, avise quem é.",
    "servidor_chave_invalida": "A chave da conta de serviço no Cloudflare está inválida. Use FIREBASE_SA com o JSON inteiro, ou os três campos FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL e FIREBASE_PRIVATE_KEY.",
    "servidor_chave_recusada": "O Google recusou a chave da conta de serviço (FIREBASE_SA). Gere uma chave nova e atualize o segredo no Cloudflare.",
    "servidor_sem_permissao_banco": "A conta de serviço não tem permissão no Firestore. Dê a ela o papel 'Usuário do Cloud Datastore' no Google Cloud.",
    "erro_interno": "Erro interno do servidor. Tente de novo; se continuar, avise o administrador.",
    "muitas_requisicoes": "Muitas requisições. Aguarde um pouco e tente de novo.",
    "tipo_nao_permitido": "Esse tipo de arquivo não é permitido (executável do Windows).",
    "arquivo_grande": "Arquivo maior que 10 MB.",
    "cota_excedida": "Você passou da cota de arquivos grandes da sua conta (50 MB no total). Apague alguns com: kh rm REPO ARQUIVO",
    "limite_arquivos": "Limite de 100 arquivos por repositório.",
    "faltam_partes": "O envio ficou incompleto. Rode o kh push de novo.",
    "parte_corrompida": "Uma parte do arquivo chegou corrompida. Rode o kh push de novo.",
    "parte_tamanho": "O arquivo mudou durante o envio. Rode o kh push de novo.",
    "envio_nao_encontrado": "O envio expirou. Rode o kh push de novo.",
    "envio_encerrado": "Esse envio já foi concluído.",
    "codigo_expirado": "O código expirou ou já foi usado. Rode de novo: kh login",
    "codigo_invalido": "Código inválido. Rode de novo: kh login",
    "token_expirado": "Este token expirou. Gere outro no site (Repositórios > Conectar pelo terminal) e rode: kh login",
    "token_somente_leitura": "Este token é somente leitura e não pode alterar repositórios.",
    "token_outro_repo": "Este token só vale para outro repositório.",
}

def die(msg, code=1):
    print("erro: " + msg, file=sys.stderr)
    sys.exit(code)

def load():
    try:
        return json.loads(CFG.read_text()).get("token", "")
    except Exception:
        return ""

def save(token):
    CFG.write_text(json.dumps({"token": token}))
    try:
        CFG.chmod(stat.S_IRUSR | stat.S_IWUSR)
    except Exception:
        pass

class ApiError(Exception):
    def __init__(self, msg, transient=False, key=""):
        Exception.__init__(self, msg)
        self.msg, self.transient, self.key = msg, transient, key

def _call(token, op, kw):
    body = json.dumps(dict(op=op, **kw)).encode()
    hdrs = {"content-type": "application/json", "user-agent": UA}
    if token:
        hdrs["authorization"] = "Bearer " + token
    req = urllib.request.Request(URL + "/api/cli", data=body, method="POST", headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read().decode())
        except Exception:
            j = {}
        key = j.get("error", "")
        msg = ERR.get(key) or ("falha (%s) %s" % (e.code, key))
        if key == "servidor_chave_invalida" and j.get("detalhe"):
            msg += "\nDetalhe: " + j["detalhe"]
        if key == "muitas_requisicoes" and j.get("retry_s"):
            msg += " (cerca de %ss)" % j["retry_s"]
        raise ApiError(msg, transient=(e.code >= 500 or e.code == 429), key=key)
    except urllib.error.URLError as e:
        raise ApiError("sem conexão com %s (%s)" % (URL, e.reason), transient=True, key="rede")
    except OSError as e:
        raise ApiError("a conexão com %s falhou (%s)" % (URL, e), transient=True, key="rede")

def api(token, op, **kw):
    try:
        return _call(token, op, kw)
    except ApiError as e:
        die(e.msg)

def api_retry(token, op, tries=4, **kw):
    """como api(), mas tenta de novo se a internet do celular falhar; se não der, levanta ApiError"""
    for i in range(tries):
        try:
            return _call(token, op, kw)
        except ApiError as e:
            if not e.transient or i == tries - 1:
                raise
            time.sleep(min(float(os.environ.get("KH_RETRY", "1")) * (2 ** i), 10))

def take_msg(a):
    """tira '-m texto' da lista de argumentos e devolve (args, msg)"""
    if "-m" in a:
        i = a.index("-m")
        if i + 1 >= len(a):
            die('use: -m "mensagem"')
        return a[:i] + a[i + 2:], a[i + 1]
    return a, None

def when(ms):
    import datetime
    try:
        return datetime.datetime.fromtimestamp(ms / 1000).strftime("%d/%m/%Y %H:%M")
    except Exception:
        return "?"

LINK = ".kiyora-repo"          # formato antigo (arquivo dentro da pasta), ainda lido se existir
RE_REPO = re.compile(r"^[A-Za-z0-9._-]{1,60}$")

def links_file():
    return CFG.with_name("kiyora-links.json")

def load_links():
    try:
        d = json.loads(links_file().read_text())
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}

def linked(cwd=None):
    """repositório ligado à pasta atual (ou a uma pasta acima dela)"""
    here = pathlib.Path(cwd or ".").resolve()
    links = load_links()
    for d in [here] + list(here.parents):
        r = links.get(str(d))
        if isinstance(r, str) and RE_REPO.match(r):
            return r
        try:
            r = json.loads((d / LINK).read_text()).get("repo", "")
            if RE_REPO.match(r or ""):
                return r
        except Exception:
            pass
    return ""

def repo_args(a, need_dir=False):
    """devolve (repo, resto). Se a pasta está ligada a um repositório, o nome pode ser omitido."""
    lk = linked()
    if lk and (not a or (need_dir and pathlib.Path(a[0]).is_dir())):
        return lk, a
    if not a:
        die("informe o repositório (ou use: kh link REPO nesta pasta)")
    return a[0], a[1:]

def need_token():
    t = os.environ.get("KH_TOKEN") or load()
    if not t:
        die("você ainda não fez login. Rode: kh login")
    return t

def ignored(rel, patterns):
    name = rel.split("/")[-1]
    return any(fnmatch.fnmatch(name, p) or fnmatch.fnmatch(rel, p) for p in patterns)

def collect(root):
    """separa o que é texto (enviado como texto) do que é binário/grande (enviado em partes)"""
    pats = list(SKIP_FILES)
    kh = root / ".khignore"
    if kh.is_file():
        pats += [l.strip() for l in kh.read_text(errors="ignore").splitlines() if l.strip() and not l.startswith("#")]
    files, bins, skipped = [], [], []
    for dp, dns, fns in os.walk(root):
        dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
        for fn in sorted(fns):
            full = pathlib.Path(dp) / fn
            rel = full.relative_to(root).as_posix()
            if ignored(rel, pats):
                continue
            if not RE_PATH.match(rel) or len(rel) > 200 or any(s in (".", "..") or s != s.strip() for s in rel.split("/")):
                skipped.append((rel, "nome ou caminho não permitido (letras, números, . _ - e espaço; até 6 pastas)"))
                continue
            try:
                size = full.stat().st_size
                with open(full, "rb") as f:
                    head = f.read(8000)
            except OSError:
                skipped.append((rel, "não foi possível ler"))
                continue
            texto = None
            if b"\x00" not in head and size <= MAX_CHARS * 4:
                try:
                    cand = full.read_bytes().decode("utf-8")
                    if len(cand) <= MAX_CHARS:
                        texto = cand
                except (UnicodeDecodeError, OSError):
                    texto = None
            if texto is not None:
                files.append((rel, texto))
                continue
            if BIN_BLOCK.search(rel):
                skipped.append((rel, "tipo não permitido (executável do Windows)"))
            elif size < 1:
                skipped.append((rel, "arquivo vazio"))
            elif size > BIN_MAX:
                skipped.append((rel, "maior que 10 MB (%.1f MB)" % (size / 1048576)))
            else:
                bins.append((rel, full, size))
    return files, bins, skipped

def _sha256_file(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1048576), b""):
            h.update(b)
    return h.hexdigest()

def upload_bin(t, repo, rel, full, size, msg):
    """envia um arquivo que não é texto em partes de 256 KB; devolve 'same' ou 'sent'"""
    import base64, hashlib
    j = api_retry(t, "bin_start", repo=repo, path=rel, size=size, sha=_sha256_file(full))
    if j.get("same"):
        return "same"
    ch, n, fid = int(j["chunk"]), int(j["n"]), j["fid"]
    with open(full, "rb") as f:
        for i in range(n):
            data = f.read(ch)
            api_retry(t, "bin_chunk", fid=fid, i=i, data=base64.b64encode(data).decode(), sha=hashlib.sha256(data).hexdigest())
            if sys.stdout.isatty() and n > 2:
                sys.stdout.write("\r  enviando %s: %d%%" % (rel, (i + 1) * 100 // n))
                sys.stdout.flush()
    if sys.stdout.isatty() and n > 2:
        sys.stdout.write("\r" + " " * (len(rel) + 24) + "\r")
    kw = {"msg": msg} if msg else {}
    api_retry(t, "bin_done", fid=fid, **kw)
    return "sent"

def abrir(url):
    """tenta abrir o endereço no navegador do aparelho (Termux, Linux, Mac); se não der, o usuário abre à mão"""
    if os.environ.get("KH_NO_OPEN"):
        return
    import shutil, subprocess
    for cmd in (["am", "start", "-a", "android.intent.action.VIEW", "-d", url], ["termux-open-url", url], ["xdg-open", url], ["open", url]):
        if shutil.which(cmd[0]):
            try:
                subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
                return
            except Exception:
                continue

def login_por_codigo():
    import time
    j = api("", "device_start")
    code, secret, url = j["code"], j["secret"], j["url"]
    print("\nPara conectar este aparelho ao Kiyora Hub:\n")
    print("  1. Abra este endereço no navegador (já tento abrir sozinho):\n     %s" % url)
    print("  2. Confira se o código é %s e toque em Autorizar.\n" % code)
    print("Aguardando a autorização (o código vale por %d minutos)..." % (int(j.get("expires_in", 600)) // 60))
    abrir(url)
    espera = float(os.environ.get("KH_POLL", "3"))
    fim = time.time() + int(j.get("expires_in", 600))
    while time.time() < fim:
        time.sleep(espera)
        r = api("", "device_poll", code=code, secret=secret)
        if r.get("pending"):
            continue
        save(r["token"])
        who = r.get("nome") or r.get("uid")
        print("Conectado como %s (token: %s, vale até %s)." % (who, r.get("name") or "sem nome", when(r["ex"])[:10]))
        print("Próximo passo: kh clone NOME-DO-REPOSITORIO   (ou: kh repos)")
        return
    die("o tempo acabou antes da autorização. Rode de novo: kh login")

def cmd_login(a):
    manual = "--token" in a
    a = [x for x in a if x != "--token"]
    t = ""
    if a:
        t = a[0].strip()
    elif not sys.stdin.isatty():
        for line in sys.stdin:
            if line.strip():
                t = line.strip()
                break
    elif manual:
        t = getpass.getpass("Cole seu token (kh_...): ").strip()
    if not t:
        return login_por_codigo()
    if not re.match(r"^kh_[a-f0-9]{48}$", t):
        die("token com formato inválido.")
    j = api(t, "whoami")
    save(t)
    print("Conectado como %s (token: %s)." % (j.get("name") or j.get("uid"), j.get("token") or "sem nome"))

def cmd_whoami(a):
    j = api(need_token(), "whoami")
    print("%s (id %s), token: %s" % (j.get("name") or "sem nome", j["uid"], j.get("token") or "sem nome"))

def cmd_repos(a):
    j = api(need_token(), "repos")
    if not j["repos"]:
        return print("Nenhum repositório. Crie com: kh new NOME")
    for r in j["repos"]:
        print("%-30s %-12s %s" % (r["name"], r["lang"], r["desc"]))

def cmd_new(a):
    if not a:
        die("uso: kh new NOME [descrição]")
    j = api(need_token(), "new", name=a[0], desc=" ".join(a[1:]))
    print("Repositório criado: " + j["name"])

def cmd_ls(a):
    repo, _ = repo_args(a)
    j = api(need_token(), "ls", repo=repo)
    if not j["files"]:
        return print("(vazio)")
    for f in j["files"]:
        print("%8d  %s%s" % (f["size"], f["path"], "  [binário]" if f["bin"] else ""))

def cmd_push(a):
    dry = "--dry" in a
    a = [x for x in a if x != "--dry"]
    a, msg = take_msg(a)
    repo, rest = repo_args(a, need_dir=True)
    root = pathlib.Path(rest[0] if rest else ".").resolve()
    if not root.is_dir():
        die("pasta não encontrada: %s" % root)
    files, bins, skipped = collect(root)
    print("%d arquivo(s) de texto e %d arquivo(s) não-texto (imagem, PDF, zip...) para enviar de %s" % (len(files), len(bins), root))
    for rel, why in skipped:
        print("  ignorado: %s (%s)" % (rel, why))
    if dry or not (files or bins):
        for rel, _ in files:
            print("  " + rel)
        for rel, _, size in bins:
            print("  %s  [arquivo, %.1f MB]" % (rel, size / 1048576))
        return
    t = need_token()
    sent = same = 0
    rejected = []
    batch, size = [], 0
    def flush():
        nonlocal batch, size, sent, same
        if not batch:
            return
        kw = {"msg": msg} if msg else {}
        j = api(t, "push", repo=repo, files=[{"path": p, "content": c} for p, c in batch], **kw)
        sent += len(j.get("sent", []))
        same += len(j.get("same", []))
        rejected.extend(j.get("rejected", []))
        for p in j.get("sent", []):
            print("  enviado: " + p)
        batch, size = [], 0
    for rel, text in files:
        if batch and (len(batch) >= BATCH_FILES or size + len(text) > BATCH_CHARS):
            flush()
        batch.append((rel, text))
        size += len(text)
    flush()
    nbin = 0
    for rel, full, sz in bins:
        try:
            r = upload_bin(t, repo, rel, full, sz, msg)
        except ApiError as e:
            rejected.append({"path": rel, "reason": e.msg})
            if e.key == "cota_excedida":
                print("  parando os envios grandes: " + e.msg)
                break
            continue
        if r == "same":
            same += 1
        else:
            nbin += 1
            print("  enviado: %s  [%.1f MB]" % (rel, sz / 1048576))
    for r in rejected:
        print("  recusado: %s (%s)" % (r["path"], r["reason"]))
    print("Pronto: %d de texto, %d arquivo(s) grande(s), %d já estavam iguais, %d recusado(s)." % (sent, nbin, same, len(rejected)))

def _pull(t, repo, dest, force):
    ls = api(t, "ls", repo=repo)["files"]
    done = 0
    for i in range(0, len(ls), 10):
        chunk = ls[i:i + 10]
        got = api(t, "get", repo=repo, paths=[f["path"] for f in chunk])["files"]
        for f in got:
            rel = f["path"]
            if rel.startswith("/") or any(s in ("", ".", "..") for s in rel.split("/")):
                print("  ignorado (caminho suspeito): " + rel)
                continue
            out = (dest / rel).resolve()
            if dest not in out.parents:
                print("  ignorado (fora da pasta): " + rel)
                continue
            if out.exists() and not force:
                print("  já existe (use -f para sobrescrever): " + rel)
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            if f.get("url"):
                if not (f["url"].startswith("https://") or f["url"].startswith(URL + "/")):
                    continue
                try:
                    req = urllib.request.Request(f["url"], headers={"user-agent": UA})
                    with urllib.request.urlopen(req, timeout=60) as r:
                        out.write_bytes(r.read())
                except Exception as e:
                    print("  falhou o download de %s (%s)" % (rel, e))
                    continue
            else:
                out.write_text(f["content"], encoding="utf-8")
            done += 1
            print("  baixado: " + rel)
    return done

def cmd_pull(a):
    force = "-f" in a
    a = [x for x in a if x != "-f"]
    repo, rest = repo_args(a, need_dir=True)
    t = need_token()
    dest = pathlib.Path(rest[0] if rest else ("." if linked() else repo)).resolve()
    done = _pull(t, repo, dest, force)
    print("Pronto: %d arquivo(s) em %s" % (done, dest))

def cmd_clone(a):
    if not a:
        die("uso: kh clone REPO [PASTA]   (REPO é o nome de um repositório da sua conta; veja com: kh repos)")
    repo = a[0].strip().strip("/").split("/")[-1]
    if not RE_REPO.match(repo):
        die("nome de repositório inválido: %s" % a[0])
    t = need_token()
    dest = pathlib.Path(a[1] if len(a) > 1 else repo).resolve()
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        die("a pasta %s já existe e não está vazia. Escolha outro nome: kh clone %s OUTRA-PASTA" % (dest, repo))
    dest.mkdir(parents=True, exist_ok=True)
    done = _pull(t, repo, dest, False)
    links = load_links()
    links[str(dest)] = repo
    links_file().write_text(json.dumps(links, indent=1))
    print("Pronto: %d arquivo(s) em %s" % (done, dest))
    print("Entre na pasta e edite: cd %s" % (a[1] if len(a) > 1 else repo))
    print("Para enviar as mudanças: kh push -m \"o que mudou\"")

def cmd_status(a):
    j = api("", "status")
    s = j.get("servidor")
    msgs = {
        "ok": "OK: o servidor do Kiyora Hub está pronto. Rode: kh login",
        "manutencao": "O Kiyora Hub está em manutenção agora. Tente mais tarde.",
        "nao_configurado": "FALTA CONFIGURAR (administrador): o servidor ainda não tem a chave do Firebase.\n"
                           "  1) kh chave --servir   (copia a chave do arquivo baixado do Firebase)\n"
                           "  2) Cloudflare > Settings > Variables and Secrets > Production: crie o segredo FIREBASE_SA\n"
                           "  3) Deployments > Retry deployment, e rode: kh status",
        "chave_invalida": "A CHAVE ESTÁ INVÁLIDA no Cloudflare (administrador). " + (j.get("detalhe") or ""),
        "chave_recusada": "O Google RECUSOU a chave (administrador): gere uma chave nova no Firebase e atualize o FIREBASE_SA.",
        "sem_permissao_banco": "SEM PERMISSÃO no Firestore (administrador): a conta de serviço precisa de acesso ao banco.",
    }
    print(msgs.get(s, "Não consegui verificar o servidor agora (%s). Tente de novo." % s))

def cmd_rm(a):
    a, msg = take_msg(a)
    if len(a) < 2:
        die('uso: kh rm REPO ARQUIVO [-m "mensagem"]')
    kw = {"msg": msg} if msg else {}
    api(need_token(), "rm", repo=a[0], path=a[1], **kw)
    print("Apagado: " + a[1])

def cmd_history(a):
    repo, _ = repo_args(a)
    j = api(need_token(), "history", repo=repo)
    if not j["commits"]:
        return print("(sem commits)")
    for c in j["commits"]:
        n = len(c.get("ch", []))
        print("%s  %-8s %2d arquivo(s)  %s" % (when(c["at"]), "terminal" if c.get("via") == "cli" else "site", n, c.get("msg", "")))

def cmd_log(a):
    j = api(need_token(), "logs")
    if not j["logs"]:
        return print("(sem registros ainda)")
    print("Registros de uso da sua conta pelo terminal (privados, só você vê):")
    for l in j["logs"]:
        print("%s  %-6s %-22s token %-12s %s %s  %s" % (when(l["at"]), l["op"], l.get("repo") or "-", l.get("tk") or "-",
              l.get("cc") or "??", l.get("ip") or "", "ok" if l.get("ok") else "FALHOU"))

def cmd_doctor(a):
    t = need_token()
    j = api(t, "whoami")
    print("conexão e token: ok (%s)" % (j.get("name") or j["uid"]))
    d = api(t, "doctor")
    print("nomes com espaço: gravar/ler/apagar ->", "ok" if d.get("get") and d.get("batch") and d.get("del") else "PROBLEMA %s" % d)
    if not (d.get("get") and d.get("batch") and d.get("del")):
        print("Avise o administrador do site: arquivos com espaço no nome podem não funcionar pelo terminal.")

def cmd_link(a):
    if not a or not RE_REPO.match(a[0]):
        die("uso: kh link REPO   (nome do repositório, ex.: meu-repo)")
    links = load_links()
    links[str(pathlib.Path(".").resolve())] = a[0]
    links_file().write_text(json.dumps(links, indent=1))
    print("Pasta ligada ao repositório %s. Agora use: kh push" % a[0])

def cmd_unlink(a):
    links = load_links()
    k = str(pathlib.Path(".").resolve())
    had = links.pop(k, None) is not None
    if had:
        links_file().write_text(json.dumps(links, indent=1))
    old = pathlib.Path(LINK)
    try:
        old.unlink()
        had = True
    except (FileNotFoundError, PermissionError, OSError):
        pass
    print("Pasta desligada." if had else "Esta pasta não estava ligada.")

def cmd_install(a):
    import shutil
    me = pathlib.Path(__file__).resolve()
    prefix = os.environ.get("PREFIX", "")
    if prefix and (pathlib.Path(prefix) / "bin").is_dir():
        dest_dir = pathlib.Path(prefix) / "bin"
    else:
        dest_dir = pathlib.Path.home() / ".local" / "bin"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / "kh"
    shutil.copyfile(str(me), str(dest))
    dest.chmod(0o755)
    print("Instalado em %s. Agora use o comando: kh help" % dest)
    if str(dest_dir) not in os.environ.get("PATH", "").split(os.pathsep):
        print('Atenção: %s não está no seu PATH. Adicione com:\n  export PATH="%s:$PATH"' % (dest_dir, dest_dir))

def _chave_dirs():
    home = pathlib.Path.home()
    ds = [home / "storage" / "downloads", pathlib.Path("/storage/emulated/0/Download"), pathlib.Path("/sdcard/Download"), home, pathlib.Path(".")]
    out, seen = [], set()
    for d in ds:
        try:
            r = d.resolve()
        except OSError:
            continue
        if r not in seen and r.is_dir():
            seen.add(r)
            out.append(r)
    return out

def _chave_candidatos():
    """procura arquivos .json que sejam chave de conta de serviço (sem imprimir nada secreto)"""
    achados = []
    for d in _chave_dirs():
        try:
            nomes = sorted(d.glob("*.json"))
        except OSError:
            continue
        for p in nomes:
            try:
                if p.stat().st_size > 20000:
                    continue
                j = json.loads(p.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(j, dict) and j.get("type") == "service_account" and j.get("private_key"):
                achados.append(p)
    return achados

def cmd_chave(a):
    import subprocess
    copiar = "--copiar" in a
    servir = "--servir" in a
    a = [x for x in a if x not in ("--copiar", "--servir")]
    if not a:
        c = _chave_candidatos()
        if not c:
            die("não encontrei nenhuma chave de conta de serviço (.json) neste aparelho.\\n"
                "1) Rode uma vez: termux-setup-storage  e toque em PERMITIR (não cancele).\\n"
                "2) Se ainda não baixou a chave, crie em Google Cloud > IAM > Contas de serviço > sua conta > Chaves > Adicionar chave > JSON.\\n"
                "3) Rode de novo: kh chave")
        if len(c) > 1:
            print("Encontrei mais de uma chave. Escolha uma e rode: kh chave CAMINHO")
            for p in c:
                print("  " + str(p))
            return
        a = [str(c[0])]
        print("Usando: " + a[0])
    p = pathlib.Path(a[0]).expanduser()
    try:
        raw = p.read_text(encoding="utf-8")
    except OSError as e:
        die("não consegui ler %s (%s).\\nSe o arquivo está em Downloads, rode antes: termux-setup-storage (e toque em PERMITIR). Ou rode só: kh chave" % (p, e.strerror or e))
    try:
        d = json.loads(raw)
    except ValueError:
        die("este arquivo não é um JSON válido. Baixe a chave de novo no Google Cloud (Contas de serviço > Chaves > Adicionar chave > JSON).")
    if not isinstance(d, dict):
        die("este arquivo não é a chave de uma conta de serviço.")
    if any(x in d for x in ("apiKey", "authDomain", "messagingSenderId")):
        die("este arquivo é a configuração WEB do Firebase, não a chave da conta de serviço.\\n"
            "Você precisa do arquivo baixado em Google Cloud > IAM > Contas de serviço > (sua conta) > Chaves > Adicionar chave > JSON.")
    falta = [x for x in ("type", "project_id", "client_email", "private_key") if not d.get(x)]
    if d.get("type") != "service_account" or falta:
        die("este arquivo não parece a chave de uma conta de serviço (faltam: %s)." % (", ".join(falta) or "type=service_account"))
    if "BEGIN PRIVATE KEY" not in d["private_key"] or "END PRIVATE KEY" not in d["private_key"]:
        die("a private_key do arquivo está incompleta. Baixe uma chave nova.")
    compact = json.dumps(d, separators=(",", ":"))
    print("Chave válida.")
    print("  projeto: %s" % d["project_id"])
    print("  conta:   %s" % d["client_email"])
    print("  tamanho: %d caracteres (JSON em uma linha só)" % len(compact))
    if servir:
        return _chave_servir(compact)
    if not copiar:
        return print("Para copiar o JSON pronto para colar no Cloudflare:\\n  kh chave --servir    (abre uma página só no seu celular; selecionar tudo e copiar)\\n  kh chave --copiar    (precisa do app Termux:API)")
    try:
        subprocess.run(["termux-clipboard-set"], input=compact.encode(), check=True, timeout=15)
        print("Copiado! Agora cole no valor de FIREBASE_SA no Cloudflare (Settings > Variables and Secrets > Production).")
    except FileNotFoundError:
        die("o comando termux-clipboard-set não existe. Rode: pkg install termux-api -y  (e instale também o app Termux:API). Ou use: kh chave --servir")
    except subprocess.TimeoutExpired:
        die("o Termux:API não respondeu. Instale o app Termux:API (da mesma loja do Termux) e abra-o uma vez. Ou use: kh chave --servir")
    except subprocess.CalledProcessError:
        die("não consegui copiar para a área de transferência. Use: kh chave --servir")

def _chave_servir(compact):
    """mostra o JSON em UMA página de texto, só neste aparelho (127.0.0.1), uma única vez"""
    import http.server, secrets, time
    path = "/" + secrets.token_urlsafe(9)
    estado = {"ok": False}
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != path:
                self.send_response(404)
                self.end_headers()
                return
            corpo = compact.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(corpo)
            estado["ok"] = True
        def log_message(self, *args):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    srv.timeout = 5
    url = "http://127.0.0.1:%d%s" % (srv.server_address[1], path)
    print("\\nAbra este endereço no Chrome do celular (vale uma vez só, por até 5 minutos):\\n\\n  " + url + "\\n")
    print("Na página: segure o dedo no texto > Selecionar tudo > Copiar. Depois volte ao Cloudflare e cole.")
    fim = time.time() + 300
    try:
        while not estado["ok"] and time.time() < fim:
            srv.handle_request()
    finally:
        srv.server_close()
    print("Pronto, a página foi fechada." if estado["ok"] else "Tempo esgotado: a página foi fechada. Rode de novo se precisar.")

def cmd_logout(a):
    try:
        CFG.unlink()
    except FileNotFoundError:
        pass
    print("Token removido deste aparelho. Para revogar de vez, use o site.")

CMDS = {"clone": cmd_clone, "status": cmd_status, "chave": cmd_chave, "link": cmd_link, "unlink": cmd_unlink, "install": cmd_install, "history": cmd_history, "log": cmd_log, "doctor": cmd_doctor, "login": cmd_login, "whoami": cmd_whoami, "repos": cmd_repos, "new": cmd_new, "ls": cmd_ls,
        "push": cmd_push, "pull": cmd_pull, "rm": cmd_rm, "logout": cmd_logout}

def main():
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help", "help"):
        return print(__doc__)
    f = CMDS.get(sys.argv[1])
    if not f:
        die("comando desconhecido: %s. Rode: kh help" % sys.argv[1])
    f(sys.argv[2:])

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        die("cancelado", 130)
    except PermissionError as e:
        die("sem permissão para gravar/ler %s.\n"
            "No Termux, rode uma vez: termux-setup-storage (e aceite a permissão).\n"
            "Se a pasta do celular continuar bloqueando, use uma pasta dentro do Termux (por exemplo ~/projeto)." % (e.filename or "esse local"))
    except OSError as e:
        die("não foi possível acessar %s (%s)." % (e.filename or "o arquivo", e.strerror or e))
