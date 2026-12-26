// Twenty locked camera plates with independent environmental effects. Every
// placement uses the same source-space crop as the CSS and refraction layers.
// Light, particles and shallow water are evaluated in screen or world space.
float glowAt(vec2 p,vec2 center,vec2 radii){
  vec2 q=(p-center)/radii;
  return exp(-dot(q,q));
}

float curtainLight(vec2 p,float phase){
  float u=p.x*7.+phase*.5;
  float base=.27+.088*sin(u+phase)+.042*sin(u*2.1-phase*.73);
  float dy=base-p.y;
  float column=noise(vec2(u*11.+phase*.91,phase*.48));
  float ribbon=smoothstep(-.04,.017,dy)*exp(-max(0.,dy)*10.);
  return ribbon*(.52+.48*column)+.23*exp(-abs(dy)*18.);
}

// Highlights from a moving bead and the thin wet trail left behind it.
// Smaller beads cling to the pane before joining the larger ones.
float glassBeads(vec2 q,float depth,float seed){
  vec2 d=q*vec2(13.,2.6)*depth+seed;
  float column=floor(d.x);
  float speed=rnd(vec2(column,seed));
  d.y-=t*(.052+.135*speed)+.025*sin(t*1.2+speed*23.);
  vec2 id=floor(d);
  vec2 local=fract(d)-.5;
  float r=rnd(id);
  local.x-=.23*sin(speed*55.)+.026*sin(q.y*32.+r);
  vec2 bead=local*vec2(1.,4.4);
  float width=.05+r*.062;
  float dist=length(bead)/width;
  float body=1.-smoothstep(.79,1.07,dist);
  float rim=exp(-sq((dist-.82)/.17));
  float specular=exp(-sq(length(bead/width+vec2(.22,.46))/.31));
  float trail=(1.-smoothstep(.014,.06,abs(local.x)))*smoothstep(-.4,-.12,local.y)*(1.-smoothstep(-.09,.0,local.y));
  return (rim*.12+body*(bead.y/width)*.19+specular*.57+trail*.05)*smoothstep(.12,.52,r);
}

vec3 shade(){
  vec2 p=landscape();
  vec2 q=planar(uv);
  int kind=int(sceneParams.x+.5);
  float phase=t*sceneParams.y;
  vec3 base=photo(p);
  float bright=lightPulse(base);
  vec3 col=base;
  vec3 cool=vec3(.70,.85,1.);
  vec3 warm=vec3(1.,.77,.42);
  float air=breeze(q,phase);
  float sky=1.-smoothstep(.18,.59,p.y);
  float ground=smoothstep(.42,.82,p.y);
  float glints=rippledLight(p,phase);
  vec2 dust=vec2(0.);

  if(kind==0){ // Aurora billows and reflects off the glacial lake
    float rays=curtainLight(p,phase)+.42*curtainLight(p+vec2(.22,-.07),phase*.83);
    float reflected=curtainLight(vec2(p.x,1.35-p.y+glints*.045),phase);
    col+=mix(vec3(.2,.91,.66),vec3(.4,.32,.98),p.y)*rays*sky*.36;
    col+=vec3(.19,.54,.48)*smoothstep(.6,.84,p.y)*(reflected*.32+glints*.07);
    col+=cool*sky*motes(q,vec2(.0),2.9,.03,3.,.15).x*.38;
  }else if(kind==1){ // Sliding beads on a rain-streaked pane
    float beads=glassBeads(q,1.,6.)+glassBeads(q,1.95,21.)*.68;
    col+=cool*beads;
    col+=vec3(.26,.16,.08)*bright*sin(phase*1.3+q.x*4.)*.11;
    col+=cool*drizzle(q,2.,1.8,2.)*.046;
  }else if(kind==2){ // Fine grains travelling laterally over the dunes
    float veil=mist(q*vec2(4.,19.)-vec2(phase*1.7,phase*.21));
    col+=vec3(.36,.19,.085)*(.35+air)*ground*veil;
    dust=motes(q,vec2(.089,-.01),1.94,.029,8.,.12)*ground;
    col+=warm*dot(dust,vec2(.27,.13));
    col*=1.+.05*air;
  }else if(kind==3){ // Snow in the warm light of the lantern
    vec2 fine=motes(q,vec2(.033,.079),2.66,.04,4.,.38);
    vec2 mid=motes(q,vec2(.021,.088),1.45,.051,10.,.34);
    vec2 close=motes(q,vec2(.018,.08),.84,.066,11.,.26);
    col+=cool*(fine.x*.55+mid.x*.76+close.x*.41+close.y*.22);
    col+=warm*bright*glowAt(p,vec2(.5,.46),vec2(.22,.31))*(.062+.031*sin(phase*3.1));
  }else if(kind==4){ // A plume rising and dissipating above the tea bowl
    float rise=.45-p.y;
    float x=p.x-.5+.025*sin(rise*14.-phase*1.15)+.012*sin(rise*22.-phase*2.28);
    float w=.038+.17*max(rise,.0);
    float cloud=density3(vec3(p*vec2(32.,16.)+vec2(phase*.32,phase*3.1),phase*.7));
    float vapor=exp(-sq(x/w))*smoothstep(.0,.056,rise)*(1.-smoothstep(.17,.51,rise));
    col=mix(col,vec3(1.,.95,.84),vapor*(.13+.39*cloud));
    col+=warm*hazeVolume(q,vec2(-.28,-.68),phase,2.)*.13;
    col+=warm*motes(q,vec2(.012,-.016),2.3,.03,9.,.1).x*.34;
  }else if(kind==5){ // Neon light spilling across rain and broken puddles
    vec3 light=mix(vec3(.37,.72,1.),vec3(.99,.26,.61),p.x);
    float rain=drizzle(q,4.,1.4,2.6)+drizzle(q,7.,.82,3.2);
    col+=light*(.24*rain+ground*glints*.12);
    col*=1.+bright*(.037*sin(phase*3.4+p.x*8.)+.015*sin(t*3.7+p.x*11.));
  }else if(kind==6 || kind==19){ // Breeze travelling across lavender or wheat
    float wave=sin(p.x*22.+p.y*7.-phase*2.5+air*4.);
    float gust=mist(q*vec2(4.,14.)-vec2(phase*1.95,.13*phase));
    col*=1.+(.055*wave+.24*(gust-.48))*ground;
    dust=motes(q,vec2(.028,-.014),1.32,.037,41.,.096);
    col+=mix(warm,vec3(.99,.79,1.),kind==6?.55:.0)*dot(dust,vec2(.32,.13))*ground;
    col+=warm*sky*(.012+.01*sin(phase*.71));
  }else if(kind==7){ // Refracted sunlight and buoyant bubbles
    float caustic=noise(q*vec2(16.,9.)+vec2(phase*.99,-phase*.47));
    float crossing=noise(q*vec2(10.,16.)-vec2(phase*.74,phase*.94));
    float caustics=1.-smoothstep(.0,.125,abs(caustic+crossing-1.));
    col+=vec3(.22,.74,.79)*caustics*.131*(.22+.78*ground);
    col+=cool*hazeVolume(q,vec2(.17,-.67),phase,2.6)*.24;
    vec2 bubbles=motes(q,vec2(.009,-.099),1.39,.04,22.,.18);
    col+=cool*dot(bubbles,vec2(.48,.13));
  }else if(kind==8){ // An undulating cloud deck
    float cloud=density3(vec3(q*vec2(5.,11.)+vec2(-phase*.72,0.),phase*.45));
    float fog=smoothstep(.28,.79,cloud)*smoothstep(.21,.56,p.y);
    col=mix(col,vec3(.71,.74,.93),fog*.25);
    col+=cool*motes(q,vec2(0.),2.64,.027,32.,.083).x*sky*.35;
    col+=vec3(.5,.37,.23)*sky*bright*(.04+.04*cos(phase));
  }else if(kind==9){ // Morning light and fog between the towers
    float fog=mist(q*vec2(3.,8.)-vec2(phase*.81,.14*phase));
    col=mix(col,vec3(.91,.79,.69),fog*(1.-bright)*.21);
    col+=warm*hazeVolume(q,vec2(.19,-.44),phase,2.36)*sky*.21;
    col+=warm*bright*(.025+.024*sin(phase*.87+q.x*4.));
  }else if(kind==10){ // Bounced candlelight and dust in the stacks
    float pulse=.49+.24*sin(2.6*t)+.19*sin(t*3.12)+.08*sin(6.3*t);
    float halo=glowAt(p,vec2(.5,.425),vec2(.154,.29));
    col*=1.+(pulse-.5)*(.11+.18*halo);
    col+=vec3(1.,.53,.19)*halo*(.035+.071*pulse);
    dust=motes(q,vec2(.009,-.016),2.,.033,37.,.094);
    col+=warm*dot(dust,vec2(.23,.069));
  }else if(kind==11){ // Sunbeams and leaves under the bamboo
    col*=1.+air*.18+breeze(q*2.7,phase*1.84)*.088;
    col+=vec3(.73,.83,.42)*hazeVolume(q,vec2(-.33,-.67),phase,2.3)*.23;
    col=petals3(col,q,2.,vec3(.58,.74,.32),.46);
  }else if(kind==12){ // Near and distant fireflies
    vec2 swarm=motes(q,vec2(.014,-.015),2.37,.039,11.,.16);
    swarm+=motes(q,vec2(-.01,-.027),1.36,.044,21.,.18);
    swarm+=motes(q,vec2(.009,-.008),.68,.048,42.,.17)*.72;
    col+=vec3(.82,.98,.26)*dot(swarm,vec2(.82,.48))*smoothstep(.15,.46,p.y);
    col*=1.+air*.19;
  }else if(kind==13){ // Mineral reflections
    float water=smoothstep(.025,.19,base.g-base.r);
    float vein=smoothstep(.05,.28,base.r-base.b);
    float caustic=noise(q*vec2(9.,16.)+vec2(phase,-.6*phase));
    col+=vec3(.09,.12,.15)*water*(caustic+glints*.4);
    col+=warm*vein*sq(max(0.,sin(q.x*5.+q.y*3.+phase)))*.114;
    col*=1.+.049*air;
  }else if(kind==14){ // Lava surge beneath cooling basalt and airborne embers
    float hot=smoothstep(.1,.5,base.r-base.g);
    float flow=noise(q*vec2(19.,27.)-vec2(phase*1.3,phase*1.6));
    col+=vec3(1.,.3,.034)*hot*(flow-.5)*.48;
    col+=vec3(.46,.15,.071)*mist(q*vec2(5.,8.)+vec2(-phase*.4,phase))*.17;
    dust=motes(q,vec2(.027,-.095),1.43,.04,9.,.13);
    col+=vec3(1.,.35,.07)*dot(dust,vec2(.71,.32));
  }else if(kind==15){ // Phosphorescence along the foam
    float foam=smoothstep(.071,.56,base.g-base.r);
    float pulse=sin(p.x*14.+p.y*18.-phase*2.1);
    col+=vec3(.0,.71,.86)*foam*(glints*.23+pulse*.10);
    vec2 spark=motes(q,vec2(-.005,.003),2.73,.044,8.,.43);
    col+=vec3(.25,.84,1.)*foam*dot(spark,vec2(.75,.22));
  }else if(kind==16){ // Maple leaves drifting above the reflection
    col=petals3(col,q,3.2,vec3(.97,.32,.07),-.44);
    col+=vec3(.105,.074,.047)*smoothstep(.44,.72,p.y)*glints;
    col*=1.+.058*air;
  }else if(kind==17){ // Light catching facets of ice
    vec2 crystal=motes(q,vec2(0.),2.83,.034,6.,.33);
    col+=cool*bright*dot(crystal,vec2(.65,.21));
    col+=cool*bright*(.027+.027*sin(q.x*5.-phase*1.1+air*2.));
    col*=1.+.052*air;
  }else{ // Starlight shining through a slow moving dust volume
    float cloud=density3(vec3(q*vec2(3.,6.)+vec2(phase*.31,0.),phase*.34));
    col+=mix(sceneA.rgb,sceneB.rgb,cloud)*.14;
    vec2 stars=motes(q,vec2(0.),3.11,.028,4.,.215);
    stars+=motes(q,vec2(0.),1.61,.032,21.,.128);
    col+=mix(cool,warm,.42)*dot(stars,vec2(.73,.24));
    col*=1.+.064*air;
  }
  return col;
}
