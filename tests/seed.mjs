// Cria os dados iniciais (página inicial e 8 rifas) sem sobrescrever o que já existe.
// Uso: node seed.mjs <email-adm> --emulador
// Só funciona no emulador: o ADM entra com Google, e o emulador aceita uma conta Google de
// teste (no site publicado, crie as rifas pelo painel). O usuário precisa já estar em /admins.
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithCredential, GoogleAuthProvider, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';

const [email] = process.argv.slice(2);
const emulador = process.argv.includes('--emulador');
if (!emulador || !email) {
  console.error('Uso: node seed.mjs <email-adm> --emulador (só no emulador)');
  process.exit(1);
}
const app = initializeApp({
  apiKey: 'AIzaSyC93zKwVzfJCo7Rq7KRtaJGpAUoy91lOOI',
  authDomain: 'rifa-gugaftv.firebaseapp.com',
  projectId: 'rifa-gugaftv',
  appId: '1:731133186825:web:c21ec41b7e5a312b0139d8',
});
const auth = getAuth(app);
const db = getFirestore(app);
if (emulador) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// Conta Google de teste do emulador (o mesmo "sub" que o e2e.mjs usa ao criar o ADM).
await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));

if (!(await getDoc(doc(db, 'config/site'))).exists()) {
  await setDoc(doc(db, 'config/site'), {
    titulo: 'Chá Rifa de Casa Nova',
    subtitulo: '',
    mensagem: 'O sorteio será realizado assim que acabarem todos os números',
    heroImagem: '/img/foto-capa.jpg',
    pix: '', whatsapp: '',
    instrucoes: 'Após reservar, faça o pagamento via Pix e envie o comprovante pelo WhatsApp. Seu número será confirmado assim que recebermos.',
  });
  console.log('config/site criado');
}

for (let i = 1; i <= 8; i++) {
  const ref = doc(db, 'rifas', `rifa-${i}`);
  if ((await getDoc(ref)).exists()) continue;
  await setDoc(ref, {
    nome: `Rifa ${i}`, premio: '', preco: 10, totalNumeros: 100, inicio: (i - 1) * 100 + 1,
    dataSorteio: '', ordem: i, ativa: true, imagem: '', criadaEm: serverTimestamp(),
  });
  console.log(`rifa-${i} criada`);
}

console.log('ok');
process.exit(0);
