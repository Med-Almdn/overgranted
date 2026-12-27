import { describe, expect, it } from 'vitest';
import { containsSecret, redact } from '../../src/assess/redact.js';
import { FAKE_SECRET } from '../fixtures/home.js';

const j = (...parts: string[]) => parts.join('');
const BODY = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const PW = j('hun', 'ter2!x');
const b64 = (s: string) => Buffer.from(s).toString('base64');

const tokens: Record<string, string> = {
  github: FAKE_SECRET,
  githubFine: j('github', '_pat_', BODY),
  gitlab: j('gl', 'pat-', BODY.slice(0, 20)),
  anthropic: j('sk-', 'ant-api03-', BODY),
  openai: j('sk-', 'proj-', BODY),
  openaiOld: j('sk-', BODY),
  aws: j('AK', 'IA', 'ABCDEFGH12345678'),
  awsSecret: j('wJalrXUtnFEMI/K7MDENG', '/bPxRfiCYzzzzzzzKEY'),
  google: j('AI', 'za', BODY.slice(0, 35)),
  slack: j('xo', 'xb-', '123456789012-abcdefghij'),
  stripe: j('sk_', 'live_', BODY.slice(0, 24)),
  npm: j('np', 'm_', BODY),
  jwt: j('ey', 'JhbGciOiJIUzI1NiJ9.', 'ey', 'JzdWIiOiIxIn0.', 'abcDEF123_-x'),
  hexKey: '0123456789abcdef'.repeat(2),
  random: 'q8Zr2LmX9vTb4KpW7nYd3HsF',
};

describe('redact hides', () => {
  it.each(Object.entries(tokens))('%s token', (_name, secret) => {
    const out = redact(`tool run ${secret} --verbose`);
    expect(out).toBe('tool run [hidden] --verbose');
  });

  it('private key blocks, also when cut off', () => {
    const begin = j('-----BEGIN RSA ', 'PRIVATE KEY-----');
    const end = j('-----END RSA ', 'PRIVATE KEY-----');
    expect(redact(`a ${begin}\nabc\ndef\n${end} b`)).toBe('a [hidden] b');
    expect(redact(`a ${begin}\nabc`)).toBe('a [hidden]');
  });

  it.each([
    `curl -H "Authorization: Bearer ${PW}" https://x.test`,
    `curl -H 'Authorization: Basic ${b64(`me:${PW}`)}' https://x.test`,
    `curl -H "X-Api-Key: ${PW}" https://x.test`,
    `curl -H "Cookie: sid=${PW}" https://x.test`,
    `curl -u me:${PW} https://x.test`,
    `curl "https://x.test/?a=1&key=${PW}&b=2"`,
    `curl https://x.test/?access_token=${PW}`,
    `psql postgres://me:${PW}@db.test/shop`,
    `psql postgres://me:a/${PW}@db.test/shop`,
    `git clone https://me:p@${PW}@git.test/a.git`,
    `export DB_PASSWORD=${PW}`,
    `PGPASSWORD='${PW} with space' psql`,
    `password="${PW} with space"`,
    `password="${PW} unclosed`,
    `$env:API_KEY = "${PW}"`,
    `{"apiKey":"${PW}"}`,
    `{\\"client_secret\\": \\"${PW} and more\\"}`,
    `tool --password ${PW} --host x`,
    `tool --password=${PW} --host x`,
    `tool --api-key "${PW}"`,
    `Connect-Thing -Password ${PW}`,
    `mysql -uroot -p${PW} shop`,
    `sshpass -p ${PW} ssh host`,
    `docker login -u me -p ${PW} reg.test`,
    `redis-cli -a ${PW} ping`,
    `echo ${PW} | sudo -S ls`,
    `npm config set //reg.test/:_authToken ${PW}`,
    `fly secrets set ANYTHING=${PW}`,
    `ConvertTo-SecureString "${PW}" -AsPlainText`,
    `ConvertTo-SecureString -AsPlainText "${PW}" -Force`,
    `ConvertTo-SecureString -Force -AsPlainText -String "${PW}"`,
    `"${PW}" | ConvertTo-SecureString -AsPlainText -Force`,
    `curl -su me:${PW} https://x.test`,
    `curl -s -u "me:${PW} with space" https://x.test`,
    `curl -b "session=${PW}" https://x.test`,
    `TOKEN=$'${PW}' run`,
    `gh secret set NAME --body ${PW}`,
    `gh secret set NAME -b"${PW}"`,
    `cmdkey /add:host /user:me /pass:${PW}`,
    `[Environment]::SetEnvironmentVariable("API_KEY","${PW}")`,
    `[Environment]::SetEnvironmentVariable('API_KEY', '${PW}', 'User')`,
    `SSHPASS=${PW} sshpass -e ssh host`,
    `curl -H "Ocp-Apim-Subscription-Key: ${PW}" https://x.test`,
    `TOKEN=$(echo ${PW}) run`,
    `TOKEN="$(echo ${PW} | base64 -d)" run`,
    `TOKEN=<${PW}>`,
    `net user bob ${PW} /add`,
    `htpasswd -b f bob ${PW}`,
    `htpasswd -nb bob ${PW}`,
    `htpasswd -cbB -C 10 f bob ${PW}`,
    `plink -ssh host -pw ${PW} ls`,
    `vault kv put secret/app user=me value=${PW}`,
    `aws ssm put-parameter --name x --value ${PW} --type String`,
    `printf ${PW} | docker login -u me --password-stdin`,
    `printf '%s' "${PW} with space" | docker login --password-stdin`,
    `docker login -u me --password-stdin <<< ${PW}`,
    `docker login --password-stdin <<EOF\n${PW}\nEOF`,
    `mysql -p"${PW} with space" shop`,
    `Server=db;User=me;Password=${PW} with space;Database=x`,
    `"Server=db;Password=${PW} with space"`,
  ])('the secret in: %s', (text) => {
    const out = redact(text);
    expect(out).toContain('[hidden]');
    expect(out).not.toContain(PW);
    expect(out).not.toContain(b64(`me:${PW}`));
    expect(out).not.toContain('with space');
    expect(redact(out)).toBe(out);
    expect(containsSecret(out)).toBe(false);
  });

  it('whole shell words, including escapes and glued quotes', () => {
    expect(redact('PASSWORD=Sum\\ mer run')).toBe('PASSWORD=[hidden] run');
    expect(redact('TOKEN="Sum""mer" run')).toBe('TOKEN="[hidden]" run');
    expect(redact(`TOKEN='Sum'"'"'mer' run`)).toBe("TOKEN='[hidden]' run");
    expect(redact('TOKEN=Sum"mer time"x run')).toBe('TOKEN=[hidden] run');
    expect(redact('mysql -p12345 shop')).toBe('mysql -p[hidden] shop');
    expect(redact('Password=Summer 2024 long;Database=x')).toBe('Password=[hidden];Database=x');
    expect(redact('curl -d "password=ab|c;d" https://x.test')).toBe(
      'curl -d "password=[hidden]" https://x.test',
    );
  });

  it('only the secret field of JSON', () => {
    expect(redact(`curl -d '{"password":"a b","x":"y"}' https://x.test`)).toBe(
      `curl -d '{"password":"[hidden]","x":"y"}' https://x.test`,
    );
  });

  it('hex keys, even next to GitHub', () => {
    const hex = '3f2a9c81d4e5b6a7980c1d2e3f4a5b6c7d8e9f01';
    expect(redact(`curl -H "X-Key-Id: ${hex}" https://api.github.com/user`)).not.toContain(hex);
    expect(redact(`git status && tool ${hex}`)).not.toContain(hex);
    expect(redact(`git config my.key ${hex}`)).not.toContain(hex);
    for (const text of [
      `git show --stat ${hex}`,
      `git -C app cherry-pick ${hex} ${hex}`,
      `https://github.com/a/b/commit/${hex}`,
    ]) {
      expect(redact(text)).toBe(text);
    }
  });

  it('keeps the surrounding text readable', () => {
    expect(redact(`Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://a.test)`)).toBe(
      'Bash(curl -H "Authorization: Bearer [hidden]" https://a.test)',
    );
    expect(redact(`tool --password=${PW} --host x`)).toBe('tool --password=[hidden] --host x');
  });
});

describe('containsSecret', () => {
  const unlabelled = ['awsSecret', 'hexKey', 'random'];
  it.each(Object.entries(tokens).filter(([name]) => !unlabelled.includes(name)))(
    'accepts %s',
    (_name, secret) => expect(containsSecret(`Bash(tool ${secret})`)).toBe(true),
  );

  it.each([
    `Bash(curl -H "Authorization: Bearer ${PW}" https://x.test)`,
    `Bash(curl -H "Authorization: Basic ${b64(`me:${PW}`)}" https://x.test)`,
    `Bash(curl -H "X-Api-Key: ${PW}" https://x.test)`,
    `Bash(curl -u me:${PW} https://x.test)`,
    `Bash(psql postgres://me:${PW}@db.test/shop)`,
    `Bash(DB_PASSWORD=${PW} ./run.sh)`,
    `Bash(PGPASSWORD='correct horse' psql)`,
    `Bash(tool --password ${PW})`,
    `Bash(AWS_SECRET_ACCESS_KEY=${PW} aws s3 ls)`,
    `Bash(tool --secret-access-key ${PW})`,
    `Bash(mysql -p${PW} shop)`,
    `Bash(sshpass -p ${PW} ssh host)`,
    `Bash(echo ${PW} | sudo -S ls)`,
    `Bash(echo ${PW} | sudo -u bob -kS ls)`,
    `Bash(echo ${PW} | docker login -u me --password-stdin)`,
    `Bash(docker login --password-stdin <<< ${PW})`,
    `Bash(docker login -u me -p ${PW} reg.test)`,
    `Bash(git clone https://me:${PW}@git.test/a.git)`,
    `Bash(redis-cli -a ${PW} ping)`,
    `Bash(net user bob ${PW} /add)`,
    `Bash(cmdkey /add:h /user:me /pass:${PW})`,
    `Bash(npm config set //reg.test/:_authToken ${PW})`,
    `Bash(grep x a.txt | mysql -p${PW} shop)`,
    `Bash(curl -k -u me:${PW} https://x.test)`,
    `PowerShell(ConvertTo-SecureString "${PW}" -AsPlainText -Force)`,
  ])('accepts %s', (text) => expect(containsSecret(text)).toBe(true));

  it.each([
    'Bash(npm run build --token-limit 5)',
    'Bash(echo "hello world" | grep login)',
    'Bash(echo hello | prettier --stdin-filepath a.ts)',
    'Bash(grep -rn "token: string" src)',
    'Bash(grep -rn "password: string" src)',
    'Bash(grep -r password= src)',
    'Bash(vitest run src/UserPasswordResetForm2FAStep3V2Test.tsx)',
    `Bash(docker inspect ${'0123456789abcdef'.repeat(2)})`,
    `Bash(xcodebuild -destination "id=${'0123456789ABCDEF'.repeat(2)}")`,
    'Bash(tool --password "$DB_PASSWORD")',
    'Bash(PASSWORD=<your-password> run)',
    'Bash(mkdir -pv /var/lib/mysql)',
    'Bash(docker login --password-stdin)',
  ])('rejects %s', (text) => expect(containsSecret(text)).toBe(false));
});

describe('ordinary commands are never accused', () => {
  it.each(
    String.raw`
gh auth login -p https -w
gh auth login --hostname github.com --git-protocol https
echo yes | sudo apt-get install build-essential
curl "http://localhost:3000?email=a@b.com"
curl "http://localhost:3000/users#a@b.com"
grep -rn "password=foo" src
echo "deb https://example.com/apt stable main" | sudo tee /etc/apt/sources.list.d/my-repos.list
wget -U "Mozilla/5.0 (X11; rv:109.0) Gecko" https://example.com
curl http://localhost:$PORT/@vite/client
curl http://localhost:3000/@fs/src/main.ts
git log --grep="password = reset"
pytest -k "token=expired1"
npx jest --pass foo
git commit -m "Rename password=foo to secret=bar12345"
git log -S"api_key=abc12345xyz" --oneline
git log --author=token --since="2 weeks ago" --format="%h %s"
git config user.signingkey ABCD1234EF567890
git config --global credential.helper store
git config set user.signingkey ABCD1234EF567890
git push -u origin feature/reset-password-token-2
git clone git@github.com:acme/secret-token-service.git
git clone ssh://git@github.com:22/acme/shop.git
git remote add origin https://me@dev.azure.com/acme/shop/_git/shop
git cherry-pick 3f2a9c81d4e5b6a7980c1d2e3f4a5b6c7d8e9f01
git stash push -m "wip: token refresh"
git diff HEAD~3 -- src/auth/password.ts
npm install --save-dev @types/node@24.1.0
npm run test -- --testNamePattern="password: reset2024x"
npm config set registry https://registry.npmjs.org/
npm config get //registry.npmjs.org/:_authToken
npm token list
npm login --registry=https://registry.npmjs.org
npm publish --access public --tag next
npx prisma generate --schema=./prisma/schema.prisma
npx eslint src --rule "no-secrets: error"
npx tsc -p tsconfig.build.json
npx playwright test -g "login with password=wrong1"
pnpm --filter @acme/token-service build
docker run -p 8080:80 -u 1000:1000 --name web nginx:1.27
docker run --rm -e NODE_ENV=production -v $(pwd):/app node:22 npm test
docker run -e POSTGRES_PASSWORD=$PGPASS -p 5432:5432 postgres:17
docker exec -it mysql mkdir -pv /var/lib/mysql/backup
docker build --secret id=npmrc,src=.npmrc -t shop:latest .
docker login ghcr.io -u me --password-stdin
docker compose -p shop-dev up -d
docker inspect --format "{{.State.Status}}" 0123456789abcdef0123456789abcdef
echo $CR_PAT | docker login ghcr.io -u me --password-stdin
echo "Logging in" && echo $TOKEN | docker login --password-stdin
kubectl get secrets -n prod
kubectl get secret db-credentials -o jsonpath="{.data.password}"
kubectl create secret generic db --from-env-file=.env
kubectl port-forward svc/postgres 5432:5432
kubectl delete pod token-service-7d9f8b6c5d-x2x9z
echo hello | kubectl get secrets
helm upgrade shop ./chart --set existingSecret=my-secret-v2
helm upgrade shop ./chart --set auth.secretName=db-secret-1
gh secret list --repo acme/shop
gh pr create --title "Fix token expiry" --body "Adds password: reset flow"
gh api repos/acme/shop/actions/secrets --jq ".secrets[].name"
gh run view 1234567890 --log
gh workflow run deploy.yml -f key=value
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/login
curl -H "Authorization: Bearer $TOKEN" https://api.example.com/v1/users
curl -H "Authorization: Bearer <token>" https://api.example.com
curl -u "$USER:$PASS" https://api.example.com
curl -fsSL https://bun.sh/install | bash
curl -A "Mozilla/5.0: test" https://example.com
curl -b cookies.txt -c cookies.txt http://localhost:3000
curl -X POST -d "name=token&count=5" http://localhost:3000/api
psql -h localhost -p 5432 -U postgres -d shop
psql "postgresql://localhost:5432/shop?user=me"
psql -c "select password_hash, token from users where id=1"
pg_dump -U postgres --no-password shop
mysql -u root -p shop
ssh -i ~/.ssh/id_ed25519 -p 2222 deploy@10.0.0.5
ssh-keygen -t ed25519 -C "me@example.com" -f ~/.ssh/deploy_key
scp -P 2222 build.zip deploy@example.com:/var/www
rsync -avz --delete dist/ deploy@example.com:/var/www/
terraform plan -var-file=secrets.tfvars -out=plan.out
terraform apply -var="key_name=deploy-key-2"
aws secretsmanager get-secret-value --secret-id prod/db/password1
aws s3 cp s3://acme-bucket/key-2024/file.csv .
gcloud secrets versions access latest --secret=api-key-v2
python -m pytest tests/test_password_reset.py -k "token and not slow"
python -c "import os; print(os.environ['API_KEY'])"
python -c "import getpass; password=getpass.getpass()"
python manage.py changepassword admin
python scripts/tokenize.py --max-tokens 4096 --token-limit 8000
pip install --index-url https://pypi.org/simple tokenizers==0.21.0
sudo pacman -S base-devel
yes | sudo pacman -S base-devel
echo y | sudo -n pacman -S docker
echo "net.core.somaxconn=1024" | sudo tee -a /etc/sysctl.conf
sed -i "s/password=.*/password=changed1/" config.ini
rg "Authorization: Bearer abc12345" src | head -5
awk -F= "/token=/ {print $2}" app.log
jq ".token" response.json
redis-cli set key value12345
openssl rand -hex 32
openssl x509 -in cert.pem -noout -text
actions/cache --cache-key=linux-node-20-3f2a9c81d4e5
Get-ChildItem -Recurse -Filter *.key
Get-Content .\config.json | Select-String "password=foo"
Get-Process | Where-Object { $_.Name -eq "token-service" }
Set-Item Env:API_KEY $key
$env:TOKEN = (Get-Content token.txt)
ConvertTo-SecureString $env:PW -AsPlainText -Force
Read-Host "Password" -AsSecureString
Invoke-RestMethod -Uri http://localhost:3000/api/token -Method Post
net user bob
cmdkey /list
`
      .trim()
      .split('\n'),
  )('%s', (command) => {
    expect(containsSecret(`Bash(${command})`)).toBe(false);
    expect(containsSecret(command)).toBe(false);
  });
});

describe('redact keeps', () => {
  it.each([
    'Bash(git status)',
    'Bash(npm run *)',
    'Bash(gh auth token:*)',
    'Bash(npm token *)',
    'Bash(grep "password=" *)',
    'Bash(export TOKEN=*)',
    'Bash(tool --token $TOKEN)',
    'Bash(tool --token "$(gh auth token)")',
    'Bash(docker run -p 8080:80 -u 1000:1000 web)',
    'Bash(docker login --password-stdin)',
    'Bash(ssh -p 2222 host)',
    'Bash(mkdir -p src/components)',
    'git checkout 3f2a9c81d4e5b6a7980c1d2e3f4a5b6c7d8e9f01',
    'docker pull web@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    'mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__batch',
    'Read(//c/Users/someone/Desktop/Projects-2027/my-shop/src/components/Button2.tsx)',
    'C:\\Users\\someone\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
    'npm install @types/node@24.1.0 eslint-plugin-react-hooks typescript-eslint',
    'pip install numpy-2.1.0-cp312-cp312-manylinux2014_x86_64.whl',
    'WebFetch(domain:docs.example.com)',
    'https://localhost:3000/@vite/client',
    'curl http://localhost:$PORT/@vite/client',
    'curl "http://localhost:3000?email=a@b.com"',
    'docker login -p 12345',
    'max_tokens=4096',
    'git log --author=me',
    'echo "a b" | grep login',
    'PWD=/home/me',
    'Read(./secrets/**)',
    'mcp__claude_ai_Google_Calendar__list_events',
  ])('%s', (text) => {
    expect(redact(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });
});

describe('redact is safe', () => {
  it.each([
    'a',
    'password=',
    'password="',
    '--token ',
    'eyJ',
    'eyJaaaaaaaa.',
    '://a:',
    '://a:b@',
    '-',
    '\\"',
    'token\\"',
    'A1',
    '-----BEGIN PRIVATE KEY',
    'curl -u a:',
    'echo a|',
    'set token ',
    'token=$(',
    'token=$x ',
    'token={{',
    'token="\'',
    'echo ',
    'vault put a=',
    '-stdin <<A\n',
    'a=1 ',
    'password=a ',
    'git show ',
    'net user ',
    ' ',
  ])('fast on long input made of %j', (piece) => {
    const text = piece.repeat(Math.ceil(200_000 / piece.length));
    const start = performance.now();
    const out = redact(text);
    expect(performance.now() - start).toBeLessThan(3000);
    expect(redact(out)).toBe(out);
  });

  it('is idempotent on mixed made-up text', () => {
    const pieces = [...Object.values(tokens), 'password=', '"', "'", ' ', ':', '--token ', '\\"'];
    pieces.push('://u:', '@', '&key=', 'Bearer ', 'curl -u ', ')', '[hidden]', '$X', '\n');
    let seed = 7;
    for (let i = 0; i < 500; i++) {
      let text = '';
      for (let k = 0; k < 8; k++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        text += pieces[seed % pieces.length];
      }
      const once = redact(text);
      expect(redact(once)).toBe(once);
      expect(once).not.toContain(FAKE_SECRET);
    }
  });
});
