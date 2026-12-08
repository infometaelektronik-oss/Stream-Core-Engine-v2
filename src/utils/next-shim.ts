export class NextRequest extends Request {
  nextUrl: URL;
  constructor(input: any, init?: any) {
    super(input, init);
    const urlStr = typeof input === 'string' ? input : (input?.url || 'http://localhost:3000');
    this.nextUrl = new URL(urlStr);
  }
}

export class NextResponse extends Response {
  static json(data: any, init?: any) {
    const headers = new Headers(init?.headers);
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return new NextResponse(JSON.stringify(data), {
      ...init,
      headers
    });
  }
}
